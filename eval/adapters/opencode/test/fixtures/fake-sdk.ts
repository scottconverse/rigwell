// Stand-in for @opencode/sdk used by the process-level adapter tests. It never opens a network connection.

import { readFileSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";

type Emit = (event: unknown) => void;

export const OpenCode = {
  async create(options: { config?: { file?: string } } = {}) {
    const mode = process.env.RIGWELL_FAKE_MODE ?? "complete";
    const configOut = process.env.RIGWELL_FAKE_CONFIG_OUT;
    if (configOut && options.config?.file) {
      writeFileSync(configOut, readFileSync(options.config.file, "utf8"));
    }
    const queue: unknown[] = [];
    let waiting: ((value: IteratorResult<unknown>) => void) | undefined;
    let closed = false;
    let idleResolve: (() => void) | undefined;
    let idle = new Promise<void>((resolve) => {
      idleResolve = resolve;
    });
    const emit: Emit = (event) => {
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve({ done: false, value: event });
      } else {
        queue.push(event);
      }
    };
    let child: ChildProcess | undefined;
    if (mode === "child") {
      child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "rigwell-adapter-test-child"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    const sessionID = "ses_fake";
    let lastMessageID = "msg_fake";
    const client = {
      sessions: {
        create: async () => ({ id: sessionID }),
        prompt: async (input: { id: string }) => {
          lastMessageID = input.id;
          queueMicrotask(() => {
            if (mode === "never") return;
            emit({ type: "session.usage.updated", data: { sessionID, tokens: { input: 4, output: 2, reasoning: 1, cache: { read: 1, write: 0 } } } });
            emit({ type: "session.text.delta", data: { sessionID, delta: "fake answer", assistantMessageID: input.id } });
            if (mode === "fail") {
              emit({ type: "session.step.ended", data: { sessionID, finish: "error" } });
            } else {
              emit({ type: "session.step.ended", data: { sessionID, finish: "stop" } });
              emit({ type: "session.execution.succeeded", data: { sessionID } });
            }
            idleResolve?.();
          });
          return { time: { created: Date.now() } };
        },
        form: { cancel: async () => ({}) },
      },
      events: {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async () => {
              const value = queue.shift();
              if (value) return { done: false, value };
              if (closed) return { done: true, value: undefined };
              return new Promise<IteratorResult<unknown>>((resolve) => {
                waiting = resolve;
              });
            },
          }),
        }),
      },
      experimental: {
        session: {
          wait: async () => {
            if (mode === "never") return new Promise(() => undefined);
            await idle;
            return {};
          },
        },
        job: { list: async () => [] },
      },
      permission: { reply: async () => ({}) },
      message: {
        list: async () => ({
          data: [
            {
              id: lastMessageID,
              role: "assistant",
              ...(mode === "fail" ? { error: { name: "APIError", data: { status: 429 } } } : {}),
            },
          ],
        }),
      },
      close: async () => {
        closed = true;
        waiting?.({ done: true, value: undefined });
        child?.kill();
      },
    };
    return client;
  },
};
