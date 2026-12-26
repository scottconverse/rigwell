import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const adapterRoot = join(import.meta.dir, "..");

function lineReader(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(): Promise<string | undefined> {
      while (true) {
        const index = buffer.indexOf("\n");
        if (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim()) return line;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) return buffer.trim() ? buffer : undefined;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

async function nextMessage(reader: ReturnType<typeof lineReader>, predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await Promise.race([reader.next(), Bun.sleep(Math.max(1, deadline - Date.now())).then(() => undefined)]);
    if (!line) break;
    const message = JSON.parse(line) as Record<string, unknown>;
    if (predicate(message)) return message;
  }
  throw new Error("Timed out waiting for the real SDK");
}

test.skipIf(process.env.RIGWELL_REAL_SDK_TEST !== "1")("real SDK boots and completes a turn against a local fake provider", async () => {
  const requests: Record<string, unknown>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/chat/completions")) {
        requests.push((await request.json()) as Record<string, unknown>);
        const chunks = [
          `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "test-model", choices: [{ index: 0, delta: { role: "assistant", content: "local answer" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, completion_tokens_details: { reasoning_tokens: 1 } } })}\n\n`,
          "data: [DONE]\n\n",
        ];
        return new Response(chunks.join(""), { headers: { "content-type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "rigwell-real-opencode-"));
  const settingsPath = join(dir, "settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      opencode: {
        providerID: "local",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        modelMap: { "request-model": "test-model" },
        contextLimit: 8192,
        maxOutputTokens: 512,
        dataDir: join(dir, "data"),
      },
    }),
  );
  const proc = Bun.spawn(
    [process.execPath, join(adapterRoot, "src", "main.ts"), "exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc", "--auto", "high", "-m", "request-model", "--cwd", dir, "--settings", settingsPath],
    { cwd: adapterRoot, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, RIGWELL_OPENCODE_SDK_MODULE: "" } },
  );
  const reader = lineReader(proc.stdout);
  const errors: string[] = [];
  void (async () => {
    const text = await new Response(proc.stderr).text();
    if (text.trim()) errors.push(text);
  })();
  try {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", type: "request", id: "1", method: "opencode.initialize_session", params: { cwd: dir, modelId: "request-model", autonomyLevel: "high", reasoningEffort: "medium" } }) + "\n");
    const initialized = await nextMessage(reader, (m) => m.type === "response" && m.id === "1", 60_000);
    if (initialized.error) throw new Error("initialize failed: " + JSON.stringify(initialized.error) + "\n" + errors.join("\n"));
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", type: "request", id: "2", method: "opencode.add_user_message", params: { text: "say hello", messageId: "eval-turn" } }) + "\n");
    const completion = await nextMessage(reader, (m) => {
      const note = (m.params as Record<string, unknown> | undefined)?.notification as Record<string, unknown> | undefined;
      return note?.type === "agent_turn_completed";
    }, 60_000);
    expect((completion.params as Record<string, unknown>).notification).toMatchObject({ reason: "completed" });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]).toMatchObject({ model: "test-model", max_tokens: 512, reasoning_effort: "medium" });
    expect(requests[0]?.temperature).toBeUndefined();
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", type: "request", id: "3", method: "opencode.close_session", params: {} }) + "\n");
    expect(await proc.exited).toBe(0);
  } finally {
    try {
      await Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }).exited;
    } catch {
      // Already gone.
    }
    server.stop(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}, 90_000);
