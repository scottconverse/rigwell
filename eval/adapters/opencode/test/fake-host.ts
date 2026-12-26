// A scriptable in-memory OpenCode host for adapter tests.

import type { HostClient, HostEvent, HostJob, HostMessage } from "../src/types";

type Emit = (event: HostEvent) => void;

export type FakeOptions = {
  sessionID?: string;
  onPrompt?: (emit: Emit, input: Record<string, unknown>) => void | Promise<void>;
  messageError?: HostMessage["error"];
  jobs?: HostJob[][];
  waitForever?: boolean;
};

export class FakeHost {
  readonly events: HostEvent[] = [];
  readonly replies: Record<string, unknown>[] = [];
  readonly cancelledForms: Record<string, unknown>[] = [];
  prompts: Record<string, unknown>[] = [];
  closes = 0;
  private queue: HostEvent[] = [];
  private waiting: ((value: IteratorResult<HostEvent>) => void) | undefined;
  private closed = false;
  private idleResolve: (() => void) | undefined;
  private idle = new Promise<void>((resolve) => {
    this.idleResolve = resolve;
  });

  readonly client: HostClient;

  constructor(private readonly options: FakeOptions = {}) {
    const sessionID = options.sessionID ?? "ses_test";
    let jobCall = 0;
    this.client = {
      sessions: {
        create: async () => ({ id: sessionID }),
        prompt: async (input) => {
          this.prompts.push(input);
          queueMicrotask(() => {
            void Promise.resolve(this.options.onPrompt?.(this.emit, input)).then(() => {
              this.idleResolve?.();
            });
          });
          return { time: { created: Date.now() } };
        },
        form: {
          cancel: async (input) => {
            this.cancelledForms.push(input);
            return {};
          },
        },
      },
      events: {
        subscribe: (subscribeOptions) => {
          const signal = subscribeOptions?.signal as AbortSignal | undefined;
          signal?.addEventListener("abort", () => {
            this.closed = true;
            this.waiting?.({ done: true, value: undefined });
            this.waiting = undefined;
          });
          return {
            [Symbol.asyncIterator]: () => this,
          };
        },
      },
      experimental: {
        session: {
          wait: async () => {
            if (this.options.waitForever) return new Promise(() => undefined);
            await this.idle;
            return {};
          },
        },
        job: {
          list: async () => {
            const jobs = this.options.jobs ?? [];
            const result = jobs[Math.min(jobCall, jobs.length - 1)] ?? [];
            jobCall++;
            return result;
          },
        },
      },
      permission: {
        reply: async (input) => {
          this.replies.push(input);
          return {};
        },
      },
      message: {
        list: async () => ({
          data: [
            {
              id: this.prompts.at(-1)?.id as string,
              role: "assistant",
              ...(this.options.messageError ? { error: this.options.messageError } : {}),
            },
          ],
        }),
      },
      close: async () => {
        this.closes++;
        this.closed = true;
        this.waiting?.({ done: true, value: undefined });
      },
    };
  }

  private emit = (event: HostEvent): void => {
    this.events.push(event);
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve({ done: false, value: event });
    } else {
      this.queue.push(event);
    }
  };

  async next(): Promise<IteratorResult<HostEvent>> {
    const value = this.queue.shift();
    if (value) return { done: false, value };
    if (this.closed) return { done: true, value: undefined };
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }
}

export function collectNotifications(writes: string[]): Record<string, unknown>[] {
  return writes
    .join("")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .map((message) => (message.params as Record<string, unknown> | undefined)?.notification)
    .filter((notification): notification is Record<string, unknown> => Boolean(notification));
}
