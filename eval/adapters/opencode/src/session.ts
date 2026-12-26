// Runs one OpenCode session and translates its events into Rigwell's stream-JSONRPC notifications.

import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { HostClient, HostEvent, HostJob, HostMessage } from "./types";
import type { AdapterIo } from "./protocol";
import { sendNotification } from "./protocol";
import { UsageTracker, type RigwellTokens } from "./usage";
import { reasonFromError, reasonFromFinish, type TurnReason } from "./reason";

const PERMISSION_MESSAGE = "The OpenCode eval adapter does not grant interactive permission requests.";
const QUESTION_MESSAGE = "This non-interactive eval run cannot ask the user questions.";
const FORM_MESSAGE = "This non-interactive eval run cannot fill out interactive forms.";

export type SessionOptions = {
  client: HostClient;
  io: AdapterIo;
  sessionID: string;
  logPath?: string;
  model?: string;
  cwd?: string;
};

export type TurnResult = {
  reason: TurnReason;
  cumulative: RigwellTokens;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export class EvalSession {
  private readonly client: HostClient;
  private readonly io: AdapterIo;
  private readonly sessionID: string;
  private readonly logPath: string | undefined;
  private readonly model: string | undefined;
  private readonly cwd: string | undefined;
  private readonly usage = new UsageTracker();
  private readonly abort = new AbortController();
  private eventsDone: Promise<void> | undefined;
  private lastFinish: string | undefined;
  private sawError = false;
  private interrupted: string | undefined;
  private permissionRejected = false;
  private formFailed = false;
  private streamError: unknown;
  private stopped = false;

  constructor(options: SessionOptions) {
    this.client = options.client;
    this.io = options.io;
    this.sessionID = options.sessionID;
    this.logPath = options.logPath;
    this.model = options.model;
    this.cwd = options.cwd;
  }

  start(): void {
    this.log({ kind: "adapter_start", sessionID: this.sessionID, model: this.model, cwd: this.cwd, pid: process.pid });
    this.eventsDone = this.consume();
  }

  private log(entry: Record<string, unknown>): void {
    if (!this.logPath) return;
    try {
      appendFileSync(this.logPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    } catch {
      // A private diagnostic log must never break a trial.
    }
  }

  private async consume(): Promise<void> {
    try {
      const stream = this.client.events.subscribe({ signal: this.abort.signal });
      for await (const event of stream) {
        if (this.abort.signal.aborted) break;
        await this.handleEvent(event);
      }
    } catch (error) {
      if (!this.abort.signal.aborted) {
        this.streamError = error;
        this.log({ kind: "stream_error", message: String(error) });
      }
    }
  }

  private async handleEvent(event: HostEvent): Promise<void> {
    const data = asRecord(event.data);
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined;
    if (event.type === "session.usage.updated") {
      const update = this.usage.update({ type: event.type, data: { sessionID, tokens: data.tokens as never } });
      if (update && update.sessionID === this.sessionID) {
        sendNotification(this.io, { type: "session_token_usage_changed", tokenUsage: update.delta });
      }
      this.log({ kind: "usage", sessionID, delta: update?.delta, cumulative: this.usage.cumulative() });
      return;
    }
    if (event.type === "session.text.delta" && sessionID === this.sessionID && typeof data.delta === "string") {
      sendNotification(this.io, {
        type: "assistant_text_delta",
        textDelta: data.delta,
        ...(typeof data.assistantMessageID === "string" ? { messageId: data.assistantMessageID } : {}),
      });
      return;
    }
    if (event.type === "session.step.ended" && sessionID === this.sessionID) {
      const finish = typeof data.finish === "string" ? data.finish : undefined;
      this.lastFinish = finish;
      if (finish === "error") this.sawError = true;
      this.log({ kind: "step", sessionID, finish, assistantMessageID: data.assistantMessageID });
      return;
    }
    if (event.type === "session.execution.failed" && sessionID === this.sessionID) {
      this.sawError = true;
      this.log({ kind: "failure", sessionID, error: data.error });
      return;
    }
    if (event.type === "session.execution.interrupted" && sessionID === this.sessionID) {
      this.interrupted = typeof data.reason === "string" ? data.reason : "user";
      this.log({ kind: "interrupted", sessionID, reason: this.interrupted });
      return;
    }
    if (event.type === "permission.asked") {
      const requestID = typeof data.id === "string" ? data.id : typeof data.requestID === "string" ? data.requestID : undefined;
      if (!requestID) return;
      this.permissionRejected = true;
      this.log({ kind: "permission_rejected", sessionID, requestID, action: data.action, resources: data.resources });
      try {
        await this.client.permission.reply({ sessionID, requestID, decision: "reject", message: PERMISSION_MESSAGE });
      } catch (error) {
        this.log({ kind: "permission_reply_failed", message: String(error) });
      }
      return;
    }
    if (event.type === "form.created") {
      const formID = typeof data.formID === "string" ? data.formID : typeof data.id === "string" ? data.id : undefined;
      const question = asRecord(data.metadata).kind === "question";
      if (!question) this.formFailed = true;
      this.log({ kind: "form_cancelled", sessionID, formID, question });
      if (formID) {
        try {
          await this.client.sessions.form.cancel({
            sessionID,
            formID,
            message: question ? QUESTION_MESSAGE : FORM_MESSAGE,
          });
        } catch (error) {
          this.log({ kind: "form_cancel_failed", message: String(error) });
        }
      }
      return;
    }
    if (event.type !== "server.connected") this.log({ kind: "event", type: event.type, sessionID });
  }

  private async runningJobs(admission: number): Promise<HostJob[]> {
    try {
      const jobs = await this.client.experimental.job.list({ sessionID: this.sessionID, descendants: true });
      return jobs.filter((job) => {
        if (job.status !== "running") return false;
        if (job.persistent === true) return false;
        const started = job.time?.started;
        return typeof started !== "number" || started >= admission;
      });
    } catch (error) {
      this.log({ kind: "job_list_failed", message: String(error) });
      return [];
    }
  }

  private async storedMessage(messageID: string): Promise<HostMessage | undefined> {
    try {
      const page = await this.client.message.list({ sessionID: this.sessionID });
      return page.data.find((message) => message.id === messageID);
    } catch (error) {
      this.log({ kind: "message_list_failed", message: String(error) });
      return undefined;
    }
  }

  async runTurn(prompt: string): Promise<TurnResult> {
    const messageID = "msg_" + randomUUID();
    const admission = Date.now();
    try {
      await this.client.sessions.prompt({
        sessionID: this.sessionID,
        id: messageID,
        text: prompt,
        delivery: "steer",
      });
    } catch (error) {
      this.log({ kind: "prompt_failed", message: String(error) });
      return { reason: reasonFromError(error), cumulative: this.usage.cumulative() };
    }

    while (!this.abort.signal.aborted) {
      try {
        await this.client.experimental.session.wait({ sessionID: this.sessionID });
      } catch (error) {
        this.log({ kind: "wait_failed", message: String(error) });
        this.sawError = true;
        break;
      }
      const running = await this.runningJobs(admission);
      if (!running.length) break;
      await sleep(200);
    }

    // Let queued text and usage events drain before the turn is declared complete.
    await sleep(50);
    const message = await this.storedMessage(messageID);
    if (message?.error) {
      this.sawError = true;
      this.log({ kind: "message_error", error: message.error });
    }

    let reason: TurnReason;
    if (this.permissionRejected) reason = "permission_rejected";
    else if (this.formFailed) reason = "error";
    else if (this.streamError) reason = "error";
    else if (message?.error) reason = reasonFromError(message.error);
    else if (this.interrupted) reason = "cancelled";
    else reason = reasonFromFinish(this.lastFinish, this.sawError);
    return { reason, cumulative: this.usage.cumulative() };
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.abort.abort();
    if (this.eventsDone) await Promise.race([this.eventsDone, sleep(1000)]);
  }
}
