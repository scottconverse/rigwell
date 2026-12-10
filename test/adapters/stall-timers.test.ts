// Custom/local stream guards: queue wait before headers, idle after headers, hard limit counted from headers,
// llama-server prompt progress. Local fake servers only.
import { afterEach, describe, expect, test } from "bun:test";
import { ChatCompletionsAdapter } from "../../src/adapters/chat.ts";
import { streamWithRetry } from "../../src/adapters/retry.ts";
import { isLocalHost, resolveGuards, usesQueueWaitRules, DEFAULT_QUEUE_WAIT_TIMEOUT_MS } from "../../src/agent/guards.ts";
import { ModelError, type StreamEvent } from "../../src/core/types.ts";
import { collect, model, request, userMsg } from "./helpers.ts";

const servers: { stop(): void }[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(); });

interface FakeOpts {
  /** Wait this long before sending response headers (queue simulation). */
  headersDelayMs?: number;
  /** SSE frames to send. */
  frames?: string[];
  /** Milliseconds between frames. */
  frameDelayMs?: number;
  /** Send headers, then never send a byte or close. */
  silentBody?: boolean;
  /** Send a comment ping every this many ms, forever. */
  pingEveryMs?: number;
  /** Never answer at all (no headers). */
  hangForever?: boolean;
  /** Answer GET /props with this JSON. */
  props?: unknown;
}

function fakeServer(o: FakeOpts) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET" && new URL(req.url).pathname.endsWith("/props")) {
        return Response.json(o.props ?? {});
      }
      await req.text().catch(() => "");
      if (o.hangForever) return await new Promise<Response>(() => {});
      if (o.headersDelayMs) await Bun.sleep(o.headersDelayMs);
      const enc = new TextEncoder();
      let pingTimer: ReturnType<typeof setInterval> | undefined;
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          if (o.silentBody) { c.enqueue(enc.encode(":\n\n")); return; } // headers and one ping, then silence
          if (o.pingEveryMs) {
            c.enqueue(enc.encode(":\n\n"));
            pingTimer = setInterval(() => { try { c.enqueue(enc.encode(":\n\n")); } catch { /* closed */ } }, o.pingEveryMs);
            return;
          }
          for (const f of o.frames ?? []) {
            c.enqueue(enc.encode(f));
            if (o.frameDelayMs) await Bun.sleep(o.frameDelayMs);
          }
          c.close();
        },
        pull() { return o.silentBody ? new Promise<void>(() => {}) : undefined; },
        cancel() { if (pingTimer) clearInterval(pingTimer); },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  servers.push({ stop: () => void server.stop(true) });
  return { url: `http://127.0.0.1:${server.port}` };
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const okFrames = (text = "hello") => [
  chunk({ role: "assistant", content: text }),
  chunk({}, "stop"),
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } })}\n\n`,
  "data: [DONE]\n\n",
];

const M = (url: string) => model("generic-chat-completion-api", url);
const customLimits = (o: { idle?: number; hard?: number; queue?: number } = {}) => ({
  idleTimeoutMs: o.idle ?? 120_000, hardLimitMs: o.hard ?? 600_000, queueWaitMs: o.queue ?? 900_000, streamProgress: false,
});

async function failure(p: Promise<unknown>): Promise<any> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected the stream to fail");
}

describe("isLocalHost", () => {
  test("this computer and the local network", () => {
    for (const h of [
      "localhost", "app.localhost", "127.0.0.1", "127.5.5.5", "[::1]", "0.0.0.0",
      "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.5", "169.254.10.10",
      "[fe80::1]", "[fc00::1]", "[fd12:3456::1]", "mybox.local", "rig.tail1234.ts.net",
      "100.64.0.1", "100.127.255.255",
    ]) expect([h, isLocalHost(h)]).toEqual([h, true]);
  });
  test("public hosts are not local", () => {
    for (const h of [
      "api.openrouter.ai", "example.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "172.15.0.1",
      "together.xyz", "api.openai.com", "1.1.1.1", "[2001:db8::1]",
    ]) expect([h, isLocalHost(h)]).toEqual([h, false]);
  });
});

describe("usesQueueWaitRules", () => {
  test("vendor cloud endpoints keep today's timers; local servers get the queue-wait rule", () => {
    expect(usesQueueWaitRules(model("anthropic", "https://api.anthropic.com"))).toBe(false);
    expect(usesQueueWaitRules(model("openai", "https://api.openai.com/v1"))).toBe(false);
    expect(usesQueueWaitRules(model("google", "https://generativelanguage.googleapis.com"))).toBe(false);
    expect(usesQueueWaitRules(model("bedrock-converse", "https://bedrock-runtime.us-east-1.amazonaws.com"))).toBe(false);
    expect(usesQueueWaitRules(model("anthropic", "https://bedrock-runtime.us-east-1.amazonaws.com", { bedrock: { awsRegion: "us-east-1" } }))).toBe(false);
    expect(usesQueueWaitRules(model("generic-chat-completion-api", "http://127.0.0.1:8080/v1"))).toBe(true);
    expect(usesQueueWaitRules(model("anthropic", "http://192.168.1.20:8080"))).toBe(true);
  });

  test("a third-party cloud endpoint is not local by default, but the all-custom setting opts it in", () => {
    const cloud = model("openai", "https://openrouter.ai/api/v1");
    expect(usesQueueWaitRules(cloud)).toBe(false);
    expect(usesQueueWaitRules(cloud, { llmQueueWaitEndpoints: "local" })).toBe(false);
    expect(usesQueueWaitRules(cloud, { llmQueueWaitEndpoints: "all-custom" })).toBe(true);
    // still never the vendor's own cloud API
    expect(usesQueueWaitRules(model("openai", "https://api.openai.com/v1"), { llmQueueWaitEndpoints: "all-custom" })).toBe(false);
  });
});

describe("resolveGuards queue wait", () => {
  test("defaults to 15 minutes and honours the setting", () => {
    expect(DEFAULT_QUEUE_WAIT_TIMEOUT_MS).toBe(900_000);
    expect(resolveGuards(undefined).queueWaitTimeoutMs).toBe(900_000);
    expect(resolveGuards({ llmQueueWaitTimeout: 42_000 }).queueWaitTimeoutMs).toBe(42_000);
    expect(resolveGuards({ llmQueueWaitTimeout: -1 }).queueWaitTimeoutMs).toBe(900_000);
  });
});

describe("custom/local stream guards", () => {
  // (a) Headers held past the idle limit: fine on a custom endpoint, an idle error on a vendor-path request.
  test("a custom endpoint is not idle-killed while the server has not started the request", async () => {
    const srv = fakeServer({ headersDelayMs: 200, frames: okFrames("late but fine") });
    const ev = await collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: customLimits({ idle: 60 }) })));
    const text = ev.filter((e: any) => e.type === "text_delta").map((e: any) => e.text).join("");
    expect(text).toBe("late but fine");
  });

  test("a vendor-path request (no queue wait) is still idle-killed while waiting for headers", async () => {
    const srv = fakeServer({ headersDelayMs: 300, frames: okFrames() });
    const e = await failure(collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: { idleTimeoutMs: 60, hardLimitMs: 600_000 } }))));
    expect(e).toBeInstanceOf(ModelError);
    expect(e.message).toContain("Stream idle");
    expect(e.opts.cause).toBe("idle");
  });

  // A cloud custom endpoint (OpenRouter) is not local: no queue wait is sent, so headers held past the idle limit fail as before.
  test("a cloud custom endpoint keeps the idle limit while waiting for headers", async () => {
    const cloud = model("openai", "https://openrouter.ai/api/v1");
    expect(usesQueueWaitRules(cloud)).toBe(false);
    const srv = fakeServer({ headersDelayMs: 300, frames: okFrames() });
    const e = await failure(collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], {
      limits: { idleTimeoutMs: 60, hardLimitMs: 600_000 },
    }))));
    expect(e).toBeInstanceOf(ModelError);
    expect(e.message).toContain("Stream idle");
    expect(e.opts.cause).toBe("idle");
  });

  test("llmQueueWaitEndpoints all-custom gives a public host the queue wait", async () => {
    const cloud = model("openai", "https://my-own-server.example.com/v1");
    expect(usesQueueWaitRules(cloud, { llmQueueWaitEndpoints: "all-custom" })).toBe(true);
    const srv = fakeServer({ headersDelayMs: 200, frames: okFrames("late but fine") });
    const ev = await collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: customLimits({ idle: 60 }) })));
    const text = ev.filter((e: any) => e.type === "text_delta").map((e: any) => e.text).join("");
    expect(text).toBe("late but fine");
  });

  // (b) No headers at all: the queue-wait limit gives a clear error.
  test("a server that never starts the request fails with the queue-wait message", async () => {
    const srv = fakeServer({ hangForever: true });
    const e = await failure(collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: customLimits({ idle: 10_000, queue: 150 }) }))));
    expect(e).toBeInstanceOf(ModelError);
    expect(e.message).toContain("did not start this request within");
    expect(e.message).toContain("all slots busy?");
    expect(e.opts.cause).toBe("queue_wait");
  });

  // A queue timeout is retried once (like an idle cut), then given up so fallback models can take over.
  test("a queue-wait failure is retried once, not once per retry profile", async () => {
    const srv = fakeServer({ hangForever: true });
    let retries = 0;
    const e = await failure(collect(streamWithRetry(new ChatCompletionsAdapter(), request(M(srv.url), [userMsg("hi")], {
      limits: customLimits({ idle: 10_000, queue: 100 }),
    }), { strategy: "non_interactive", baseDelayMs: 1, sleep: async () => {}, onRetry: () => { retries++; } })));
    expect(e.opts.cause).toBe("queue_wait");
    expect(retries).toBe(1);
  });

  // (c) Headers, then silence: the idle limit applies as today.
  test("after headers, a silent stream is still an idle error", async () => {
    const srv = fakeServer({ silentBody: true });
    const e = await failure(collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: customLimits({ idle: 120 }) }))));
    expect(e).toBeInstanceOf(ModelError);
    expect(e.message).toContain("Stream idle");
    expect(e.opts.cause).toBe("idle");
  });

  // (d) The hard limit counts from the headers, so queue wait does not eat it.
  test("the hard limit starts when the headers arrive, not at send", async () => {
    const srv = fakeServer({ headersDelayMs: 250, pingEveryMs: 25 });
    const started = Date.now();
    const e = await failure(collect(new ChatCompletionsAdapter().stream(request(M(srv.url), [userMsg("hi")], { limits: customLimits({ idle: 5_000, hard: 150 }) }))));
    const total = Date.now() - started;
    expect(e).toBeInstanceOf(ModelError);
    expect(e.opts.cause).toBe("hard_limit");
    // 250 ms of queue wait + 150 ms of reading: the hard limit must not have started at send.
    expect(total).toBeGreaterThanOrEqual(350);
    expect(e.opts.elapsedMs).toBeGreaterThanOrEqual(100);
    expect(e.opts.elapsedMs).toBeLessThan(400);
  });

  // (e) prompt_progress events are status only, never reply text, and return_progress goes to llama-server only.
  test("prompt_progress becomes status events and no reply text", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (req.method === "GET" && u.pathname.endsWith("/props")) return Response.json({ model_path: "/models/x.gguf", total_slots: 1 });
        bodies.push(JSON.parse(await req.text().catch(() => "{}")));
        const frames = [
          `data: ${JSON.stringify({ prompt_progress: { total: 100, cache: 0, processed: 47, time_ms: 12 } })}\n\n`,
          `data: ${JSON.stringify({ prompt_progress: { total: 100, cache: 0, processed: 100, time_ms: 30 } })}\n\n`,
          ...okFrames("done"),
        ];
        return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
      },
    });
    servers.push({ stop: () => void server.stop(true) });
    const events: StreamEvent[] = await collect(new ChatCompletionsAdapter().stream(request(M(`http://127.0.0.1:${server.port}`), [userMsg("hi")], {
      limits: { idleTimeoutMs: 120_000, hardLimitMs: 600_000, queueWaitMs: 900_000, streamProgress: true },
    })));
    const progress = events.filter((e): e is Extract<StreamEvent, { type: "prompt_progress" }> => e.type === "prompt_progress");
    expect(progress.map((p) => p.processed)).toEqual([47, 100]);
    expect(progress[0]!.total).toBe(100);
    const doneEv = events.find((e) => e.type === "message_done") as any;
    expect(doneEv.content).toEqual([{ type: "text", text: "done" }]);
    expect(bodies[0]!.return_progress).toBe(true);
    expect(JSON.stringify(doneEv.content)).not.toContain("prompt_progress");
  });

  test("return_progress is only sent when /props confirms llama-server", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (req.method === "GET" && u.pathname.endsWith("/props")) return Response.json({ object: "list", data: [] });
        bodies.push(JSON.parse(await req.text().catch(() => "{}")));
        return new Response(okFrames("hi").join(""), { headers: { "content-type": "text/event-stream" } });
      },
    });
    servers.push({ stop: () => void server.stop(true) });
    const url = `http://127.0.0.1:${server.port}`;
    await collect(new ChatCompletionsAdapter().stream(request(M(url), [userMsg("hi")], {
      limits: { queueWaitMs: 900_000, streamProgress: true },
    })));
    expect(bodies[0]).toBeDefined();
    expect("return_progress" in bodies[0]!).toBe(false);
  });
});
