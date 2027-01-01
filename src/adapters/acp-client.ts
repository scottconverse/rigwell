// Clean-room Agent Client Protocol (ACP) v1 stdio JSON-RPC 2.0 client adapter.
// Spawns an explicit command argv (no shell expansion), speaks initialize -> session/new -> session/prompt,
// streams session/update notifications as Rigwell StreamEvents, bridges session/request_permission into
// Rigwell's permission flow (failing closed when unhandled), and supports session/cancel on abort.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import {
  ModelError,
  type ContentBlock,
  type ModelAdapter,
  type ModelRequest,
  type StreamEvent,
  type TokenUsage,
} from "../core/types.ts";
import { nativeEnvironment, nativePrompt } from "./native-cli.ts";

export const ACP_CLIENT_PROTOCOL_VERSION = 1;

const failure = (message: string) => new ModelError("rejected", message, { retryable: false });
const cleanError = (text: string) =>
  text
    .replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
    .slice(0, 700);

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpPermissionRequest {
  sessionId?: string;
  requestId?: string;
  toolCall?: unknown;
  options?: AcpPermissionOption[];
}

export interface AcpClientOptions {
  /** Override command argv (otherwise uses req.model.command). */
  command?: string[];
  /** Override child environment (defaults to process.env without inherited provider API keys, so signed-in accounts are used). */
  env?: NodeJS.ProcessEnv;
  /** Client version reported in ACP initialize. */
  clientVersion?: string;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/** Terminate a spawned child process tree cleanly across platforms. */
function terminateChild(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.killed) return;
  if (child.pid) {
    if (process.platform === "win32") {
      const killer = spawn(
        path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore" },
      );
      killer.on("error", () => {
        try { child.kill(); } catch { /* ignore */ }
      });
      return;
    }
    try {
      process.kill(-child.pid, "SIGTERM");
      return;
    } catch {
      /* fall back to direct kill */
    }
  }
  try { child.kill(); } catch { /* ignore */ }
}

/** Pick the best ACP permission option matching allow or reject semantics. */
export function selectAcpPermissionOption(
  options: AcpPermissionOption[] | undefined,
  allow: boolean,
): { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } } {
  const list = Array.isArray(options) ? options : [];
  if (allow) {
    const pick =
      list.find((o) => o.kind === "allow_once" || o.optionId === "proceed_once") ??
      list.find((o) => o.kind === "allow_always" || o.optionId === "proceed_always") ??
      list[0];
    if (pick?.optionId) {
      return { outcome: { outcome: "selected", optionId: pick.optionId } };
    }
    return { outcome: { outcome: "selected", optionId: "proceed_once" } };
  }
  const reject =
    list.find((o) => o.kind === "reject_once" || o.optionId === "cancel" || o.optionId === "reject") ??
    list.find((o) => o.kind === "reject_always");
  if (reject?.optionId) {
    return { outcome: { outcome: "selected", optionId: reject.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/** Extract tool name and input object from an ACP session/request_permission toolCall payload. */
function extractToolInfo(toolCall: unknown): { name: string; input: Record<string, unknown> } {
  if (Array.isArray(toolCall) && toolCall.length > 0) {
    return extractToolInfo(toolCall[0]);
  }
  if (toolCall && typeof toolCall === "object") {
    const obj = toolCall as Record<string, unknown>;
    const name =
      (typeof obj.name === "string" && obj.name) ||
      (typeof obj.title === "string" && obj.title) ||
      (typeof obj.toolName === "string" && obj.toolName) ||
      "acp_tool";
    const rawInput = obj.rawInput ?? obj.input ?? obj.arguments;
    const input =
      rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
        ? (rawInput as Record<string, unknown>)
        : {};
    return { name, input };
  }
  return { name: "acp_tool", input: {} };
}

/** Extract text from an ACP session/update content field. */
function extractUpdateText(update: Record<string, unknown>): string {
  const content = update.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && !Array.isArray(content)) {
    const c = content as Record<string, unknown>;
    if (typeof c.text === "string") return c.text;
  }
  if (typeof update.text === "string") return update.text;
  return "";
}

/** Map an ACP stopReason string to Rigwell's message_done stopReason. */
function mapAcpStopReason(reason: unknown): "end_turn" | "tool_use" | "max_tokens" | "other" {
  switch (reason) {
    case "end_turn":
    case "completed":
      return "end_turn";
    case "max_tokens":
    case "max_turn_requests":
      return "max_tokens";
    default:
      return "other";
  }
}

/**
 * Low-level stdio JSON-RPC 2.0 client for a single spawned ACP agent process.
 * Handles bidirectional requests (client -> agent and agent -> client), notifications,
 * line framing, and clean process teardown.
 */
export class AcpStdioClient {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<string | number, PendingRpc>();
  private nextId = 0;
  private stdoutBuf = "";
  private stderrTail = "";
  private closed = false;
  private closeError: Error | undefined;
  private closePromise: Promise<void> | undefined;

  constructor(
    command: string[],
    opts: {
      cwd: string;
      env?: NodeJS.ProcessEnv;
      onNotification?: (method: string, params: Record<string, unknown>) => void;
      onServerRequest?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
    },
  ) {
    if (!Array.isArray(command) || command.length === 0 || !command[0]) {
      throw failure("ACP command must be a non-empty argv array");
    }
    const [exe, ...args] = command;
    this.child = spawn(exe, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");

    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-32_768);
    });

    this.child.stdout.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      let nl: number;
      while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        this.handleLine(line, opts.onNotification, opts.onServerRequest);
      }
    });

    this.child.stdin.on("error", () => {
      this.failAll(failure("ACP agent closed stdin unexpectedly"));
    });

    this.child.on("error", (err) => {
      this.failAll(failure(`Could not start ACP agent (${exe}): ${cleanError(err.message)}`));
    });

    this.child.on("close", (code) => {
      const detail = this.stderrTail.trim() ? `: ${cleanError(this.stderrTail.trim())}` : "";
      this.failAll(
        code === 0
          ? failure("ACP agent exited before completing the request")
          : failure(`ACP agent exited with code ${code ?? "unknown"}${detail}`),
      );
    });
  }

  private handleLine(
    line: string,
    onNotification?: (method: string, params: Record<string, unknown>) => void,
    onServerRequest?: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  ): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // Response to one of our requests
    if (msg.id !== undefined && msg.method === undefined) {
      const id = msg.id as string | number;
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { code?: number; message?: string };
        waiter.reject(failure(`ACP error${errObj.code !== undefined ? ` (${errObj.code})` : ""}: ${cleanError(errObj.message ?? "unknown error")}`));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    // Server -> client request (has both id and method)
    if (msg.id !== undefined && typeof msg.method === "string") {
      const id = msg.id as string | number;
      const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
      const handler = onServerRequest
        ? onServerRequest(msg.method, params)
        : Promise.reject(new Error(`Unsupported client method: ${msg.method}`));
      handler
        .then((result) => this.sendRaw({ jsonrpc: "2.0", id, result }))
        .catch((err) =>
          this.sendRaw({
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          }),
        );
      return;
    }

    // Server -> client notification
    if (typeof msg.method === "string") {
      const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
      onNotification?.(msg.method, params);
    }
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = err;
    for (const waiter of this.pending.values()) {
      waiter.reject(err);
    }
    this.pending.clear();
  }

  private sendRaw(msg: unknown): void {
    if (this.closed || this.child.exitCode !== null) return;
    try {
      this.child.stdin.write(JSON.stringify(msg) + "\n");
    } catch {
      /* stdin error handler will reject pending calls */
    }
  }

  request<T = Record<string, unknown>>(method: string, params: Record<string, unknown>, timeoutMs = 60_000): Promise<T> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? failure("ACP client is closed"));
    }
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new ModelError("timeout", `ACP request '${method}' timed out after ${timeoutMs}ms`, { retryable: false }));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      this.closed = true;
      for (const waiter of this.pending.values()) {
        waiter.reject(failure("ACP client closed"));
      }
      this.pending.clear();
      try { this.child.stdin.end(); } catch { /* ignore */ }
      terminateChild(this.child);
      if (this.child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          this.child.once("close", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    })();
    return this.closePromise;
  }
}

/**
 * Rigwell ModelAdapter that delegates a turn to any local ACP v1 stdio agent.
 * Configured via `customModels[]` with `executionBackend: "acp"` and `command: string[]`.
 */
export class AcpClientAdapter implements ModelAdapter {
  constructor(private options: AcpClientOptions = {}) {}

  async *stream(req: ModelRequest): AsyncGenerator<StreamEvent> {
    if (req.signal?.aborted) throw failure("ACP execution cancelled before launch");

    const command = this.options.command ?? req.model.command;
    if (!Array.isArray(command) || command.length === 0 || !command[0]) {
      throw failure("ACP model requires a non-empty command array (no shell expansion)");
    }

    const cwd = req.nativeExecution?.cwd ?? process.cwd();
    const promptText = nativePrompt(req);
    const requestId = crypto.randomUUID();
    const queue: StreamEvent[] = [];
    const seenTools = new Map<string, string>();
    let wake: (() => void) | undefined;
    let promptDone = false;
    let promptError: unknown;
    let stopReason: "end_turn" | "tool_use" | "max_tokens" | "other" = "end_turn";
    let accumulatedText = "";
    let accumulatedThinking = "";
    let usage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      thinkingTokens: 0,
    };

    const push = (event: StreamEvent) => {
      queue.push(event);
      wake?.();
      wake = undefined;
    };

    const controller = new AbortController();
    const combinedSignal = req.signal ? AbortSignal.any([controller.signal, req.signal]) : controller.signal;
    let activeSessionId: string | undefined;

    const client = new AcpStdioClient(command, {
      cwd,
      env: this.options.env ?? nativeEnvironment(process.env),
      onNotification: (method, params) => {
        if (method !== "session/update") return;
        const update = params.update as Record<string, unknown> | undefined;
        if (!update || typeof update !== "object") return;
        const kind = update.sessionUpdate;
        if (kind === "agent_message_chunk") {
          const delta = extractUpdateText(update);
          if (delta) {
            accumulatedText += delta;
            push({ type: "text_delta", index: 0, text: delta });
          }
        } else if (kind === "agent_thought_chunk") {
          const delta = extractUpdateText(update);
          if (delta) {
            accumulatedThinking += delta;
            push({ type: "thinking_delta", index: 0, text: delta });
          }
        } else if (kind === "tool_call") {
          const id = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
          const name =
            (typeof update.name === "string" && update.name) ||
            (typeof update.title === "string" && update.title) ||
            "acp_tool";
          if (id) {
            seenTools.set(id, name);
            push({ type: "native_tool_metric", id: `${requestId}:${id}`, name, status: "started" });
          }
        } else if (kind === "tool_call_update") {
          const id = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
          if (id) {
            const name = seenTools.get(id) ?? (typeof update.title === "string" ? update.title : "acp_tool");
            const status = update.status;
            if (status === "failed" || update.isError === true) {
              push({ type: "native_tool_metric", id: `${requestId}:${id}`, name, status: "failure" });
            } else if (status === "completed") {
              push({ type: "native_tool_metric", id: `${requestId}:${id}`, name, status: "success" });
            }
          }
        } else if (kind === "turn_completed") {
          const u = update.tokenUsage as Record<string, unknown> | undefined;
          if (u && typeof u === "object") {
            usage = {
              inputTokens: typeof u.inputTokens === "number" ? u.inputTokens : usage.inputTokens,
              outputTokens: typeof u.outputTokens === "number" ? u.outputTokens : usage.outputTokens,
              cacheCreationTokens: typeof u.cacheCreationTokens === "number" ? u.cacheCreationTokens : usage.cacheCreationTokens,
              cacheReadTokens: typeof u.cacheReadTokens === "number" ? u.cacheReadTokens : usage.cacheReadTokens,
              thinkingTokens: typeof u.thinkingTokens === "number" ? u.thinkingTokens : usage.thinkingTokens,
            };
          }
        }
      },
      onServerRequest: async (method, params) => {
        if (method === "session/request_permission") {
          const p = params as AcpPermissionRequest;
          if (req.nativeExecution?.skipPermissions && !req.nativeExecution?.readOnly) {
            return selectAcpPermissionOption(p.options, true);
          }
          const ask = req.nativeExecution?.coordination?.requestNativePermission;
          if (!ask) {
            // Fail closed (Decision 330): never silently approve without a permission handler or explicit skipPermissions.
            return selectAcpPermissionOption(p.options, false);
          }
          const { name, input } = extractToolInfo(p.toolCall);
          const decision = await ask(name, input, combinedSignal);
          return selectAcpPermissionOption(p.options, decision.behavior === "allow");
        }
        throw new Error(`Unsupported ACP client request: ${method}`);
      },
    });

    const onAbort = () => {
      if (activeSessionId) {
        client.notify("session/cancel", { sessionId: activeSessionId });
      }
      void client.close();
    };
    req.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      // 1. Handshake
      await client.request(
        "initialize",
        {
          protocolVersion: ACP_CLIENT_PROTOCOL_VERSION,
          clientInfo: { name: "rigwell", version: this.options.clientVersion ?? "0.8.0" },
          clientCapabilities: {},
        },
        30_000,
      );

      if (req.signal?.aborted) throw failure("ACP execution cancelled");

      // 2. Create session
      const newSessionParams: Record<string, unknown> = { cwd, mcpServers: [] };
      if (req.model.model && req.model.model !== "default") {
        newSessionParams.modelId = req.model.model;
      }
      if (req.nativeExecution?.readOnly) {
        newSessionParams.modeId = req.nativeExecution.synthesis ? "spec" : "off";
      } else if (req.nativeExecution?.skipPermissions) {
        newSessionParams.modeId = "high";
      }

      interface AcpModelOptionState {
        currentModelId?: string;
      }
      interface AcpConfigOptionState {
        id?: string;
        currentValue?: string;
      }
      interface AcpSessionResponse {
        sessionId?: string;
        models?: AcpModelOptionState;
        configOptions?: AcpConfigOptionState[];
      }
      const sessionRes = await client.request<AcpSessionResponse>("session/new", newSessionParams, 30_000);
      if (!sessionRes?.sessionId || typeof sessionRes.sessionId !== "string") {
        throw failure("ACP agent returned an invalid session/new response (missing sessionId)");
      }
      activeSessionId = sessionRes.sessionId;

      // Some agents ignore session/new modelId and expose a model selector instead (ACP models or configOptions).
      // Select the configured model explicitly and fail loudly if the agent keeps a different one.
      const requestedModel = req.model.model && req.model.model !== "default" ? req.model.model : undefined;
      const modelConfigOf = (res: AcpSessionResponse | undefined) =>
        Array.isArray(res?.configOptions) ? res.configOptions.find((o) => o && o.id === "model") : undefined;
      const currentModelOf = (res: AcpSessionResponse | undefined): { current?: string; via: "models" | "config" | "none" } => {
        const fromModels = typeof res?.models?.currentModelId === "string" ? res.models.currentModelId : undefined;
        if (fromModels !== undefined) return { current: fromModels, via: "models" };
        const fromConfig = modelConfigOf(res)?.currentValue;
        if (typeof fromConfig === "string") return { current: fromConfig, via: "config" };
        return { via: "none" };
      };
      if (requestedModel) {
        const initial = currentModelOf(sessionRes);
        if (initial.via !== "none" && initial.current !== requestedModel) {
          let next: AcpSessionResponse | undefined;
          try {
            next = initial.via === "models"
              ? await client.request<AcpSessionResponse>("session/set_model", { sessionId: activeSessionId, modelId: requestedModel }, 30_000)
              : await client.request<AcpSessionResponse>("session/set_config_option", { sessionId: activeSessionId, configId: "model", value: requestedModel }, 30_000);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            throw failure(`ACP agent could not select model ${requestedModel}: ${cleanError(message)}`);
          }
          const selected = currentModelOf(next);
          if (selected.via !== "none" && selected.current !== requestedModel) {
            throw failure(`ACP agent kept model ${selected.current ?? "(none)"} instead of ${requestedModel}`);
          }
        }
      }

      if (req.signal?.aborted) {
        client.notify("session/cancel", { sessionId: activeSessionId });
        throw failure("ACP execution cancelled");
      }

      // 3. Stream session/prompt
      const hardLimitMs = req.limits?.hardLimitMs ?? 600_000;
      const promptPromise = client
        .request<{ stopReason?: string; usage?: Record<string, unknown> }>(
          "session/prompt",
          {
            sessionId: activeSessionId,
            prompt: [{ type: "text", text: promptText }],
          },
          hardLimitMs,
        )
        .then((res) => {
          stopReason = mapAcpStopReason(res?.stopReason);
          const u = res?.usage;
          if (u && typeof u === "object") {
            usage = {
              inputTokens: typeof u.inputTokens === "number" ? u.inputTokens : usage.inputTokens,
              outputTokens: typeof u.outputTokens === "number" ? u.outputTokens : usage.outputTokens,
              cacheCreationTokens: typeof u.cacheCreationTokens === "number" ? u.cacheCreationTokens : usage.cacheCreationTokens,
              cacheReadTokens: typeof u.cacheReadTokens === "number" ? u.cacheReadTokens : usage.cacheReadTokens,
              thinkingTokens: typeof u.thinkingTokens === "number" ? u.thinkingTokens : usage.thinkingTokens,
            };
          }
        })
        .catch((err) => {
          promptError = err;
        })
        .finally(() => {
          promptDone = true;
          wake?.();
          wake = undefined;
        });

      while (!promptDone || queue.length > 0) {
        while (queue.length > 0) {
          yield queue.shift()!;
        }
        if (!promptDone) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (promptDone || queue.length > 0) resolve();
          });
        }
      }

      await promptPromise;
      if (req.signal?.aborted) throw failure("ACP execution cancelled");
      if (promptError) throw promptError;

      const content: ContentBlock[] = [];
      if (accumulatedThinking) content.push({ type: "thinking", thinking: accumulatedThinking });
      content.push({ type: "text", text: accumulatedText });
      yield { type: "message_done", content, stopReason, usage };
    } finally {
      controller.abort();
      req.signal?.removeEventListener("abort", onAbort);
      await client.close();
    }
  }
}
