import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const adapterRoot = join(import.meta.dir, "..");
const fakeSdk = join(adapterRoot, "test", "fixtures", "fake-sdk.ts");
const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rigwell-opencode-adapter-test-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

type Spawned = {
  pid: number;
  stdin: { write(data: string): unknown };
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
};

type Reader = { next(): Promise<string | undefined> };

function lineReader(stream: ReadableStream<Uint8Array>): Reader {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next() {
      while (true) {
        const index = buffer.indexOf("\n");
        if (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim()) return line;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) {
          if (buffer.trim()) {
            const line = buffer;
            buffer = "";
            return line;
          }
          return undefined;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

async function nextMessage(reader: Reader, predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 5000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await Promise.race([reader.next(), Bun.sleep(Math.max(1, deadline - Date.now())).then(() => undefined)]);
    if (!line) break;
    const message = JSON.parse(line) as Record<string, unknown>;
    if (predicate(message)) return message;
  }
  throw new Error("Timed out waiting for a protocol message");
}

function spawnAdapter(args: string[], env: Record<string, string> = {}): Spawned {
  return Bun.spawn([process.execPath, join(adapterRoot, "src", "main.ts"), ...args], {
    cwd: adapterRoot,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, RIGWELL_OPENCODE_SDK_MODULE: fakeSdk, ...env },
  });
}

async function closeTree(pid: number): Promise<void> {
  try {
    await Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }).exited;
  } catch {
    // Already gone.
  }
}

function settings(dir: string, dataDir: string): string {
  const path = join(dir, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({
      opencode: {
        providerID: "test-provider",
        baseURL: "http://127.0.0.1:9/v1",
        modelMap: { "request-model": "test-model" },
        contextLimit: 8192,
        maxOutputTokens: 512,
        dataDir,
      },
    }),
  );
  return path;
}

function initLine(cwd: string, id = "1"): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    type: "request",
    id,
    method: "opencode.initialize_session",
    params: { cwd, modelId: "request-model", autonomyLevel: "high", reasoningEffort: "medium" },
  }) + "\n";
}

function addLine(id = "2"): string {
  return JSON.stringify({ jsonrpc: "2.0", type: "request", id, method: "opencode.add_user_message", params: { text: "do it", messageId: "eval-turn" } }) + "\n";
}

describe("adapter process", () => {
  test("prints a version", async () => {
    const proc = Bun.spawn([process.execPath, join(adapterRoot, "src", "main.ts"), "--version"], {
      cwd: adapterRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    expect(code).toBe(0);
    expect(out.trim()).toStartWith("0.1.0 (OpenCode SDK 2.6.7)");
  });

  test("runs the protocol through completion and close", async () => {
    const dir = tempDir();
    const dataDir = join(dir, "data");
    const configOut = join(dir, "config-out.json");
    const eventLog = join(dir, "events.jsonl");
    const settingsPath = settings(dir, dataDir);
    const cwd = dir;
    const proc = spawnAdapter(
      ["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc", "--auto", "high", "-m", "request-model", "--cwd", cwd, "--settings", settingsPath],
      { RIGWELL_FAKE_MODE: "complete", RIGWELL_FAKE_CONFIG_OUT: configOut, RIGWELL_OPENCODE_EVENT_LOG: eventLog },
    );
    const reader = lineReader(proc.stdout);
    try {
      proc.stdin.write(initLine(cwd));
      const initialized = await nextMessage(reader, (m) => m.type === "response" && m.id === "1");
      expect(initialized.result).toMatchObject({ sessionId: "ses_fake" });
      proc.stdin.write(addLine());
      await nextMessage(reader, (m) => m.type === "response" && m.id === "2");
      const completion = await nextMessage(reader, (m) => {
        const notification = (m.params as Record<string, unknown> | undefined)?.notification as Record<string, unknown> | undefined;
        return notification?.type === "agent_turn_completed";
      });
      expect((completion.params as Record<string, unknown>).notification).toMatchObject({
        type: "agent_turn_completed",
        reason: "completed",
        cumulativeTokenUsage: { inputTokens: 4, cacheReadTokens: 1, cacheCreationTokens: 0, outputTokens: 3 },
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", type: "request", id: "3", method: "opencode.close_session", params: {} }) + "\n");
      const code = await proc.exited;
      expect(code).toBe(0);
      const config = JSON.parse(readFileSync(configOut, "utf8")) as Record<string, any>;
      expect(config.permissions).toEqual([
        { action: "*", resource: "*", effect: "allow" },
        { action: "artifact_publish", resource: "*", effect: "allow" },
      ]);
      expect(config.websearch).toBe(false);
      expect(config.providers["test-provider"].settings.baseURL).toBe("http://127.0.0.1:9/v1");
      expect(config.providers["test-provider"].models["test-model"].limit).toEqual({ context: 8192, output: 512 });
      expect(config.providers["test-provider"].models["test-model"].body).toEqual({ max_tokens: 512, reasoning_effort: "medium" });
      const events = readFileSync(eventLog, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(events[0]).toMatchObject({ kind: "adapter_start", sessionID: "ses_fake", model: "test-model" });
      expect(events.some((event) => event.kind === "usage")).toBe(true);
    } finally {
      await closeTree(proc.pid);
    }
  }, 20_000);

  test("reports the failing turn reason and closes cleanly", async () => {
    const dir = tempDir();
    const settingsPath = settings(dir, join(dir, "data"));
    const proc = spawnAdapter(
      ["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc", "--auto", "high", "-m", "request-model", "--cwd", dir, "--settings", settingsPath],
      { RIGWELL_FAKE_MODE: "fail" },
    );
    const reader = lineReader(proc.stdout);
    try {
      proc.stdin.write(initLine(dir));
      await nextMessage(reader, (m) => m.type === "response" && m.id === "1");
      proc.stdin.write(addLine());
      const completion = await nextMessage(reader, (m) => {
        const notification = (m.params as Record<string, unknown> | undefined)?.notification as Record<string, unknown> | undefined;
        return notification?.type === "agent_turn_completed";
      });
      expect((completion.params as Record<string, unknown>).notification).toMatchObject({ reason: "model_rate_limited" });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", type: "request", id: "3", method: "opencode.close_session", params: {} }) + "\n");
      expect(await proc.exited).toBe(0);
    } finally {
      await closeTree(proc.pid);
    }
  }, 20_000);

  test("leaves no child process when the tree is killed", async () => {
    if (process.platform !== "win32") return;
    const dir = tempDir();
    const settingsPath = settings(dir, join(dir, "data"));
    const proc = spawnAdapter(
      ["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc", "--auto", "high", "-m", "request-model", "--cwd", dir, "--settings", settingsPath],
      { RIGWELL_FAKE_MODE: "child" },
    );
    try {
      proc.stdin.write(initLine(dir));
      await nextMessage(lineReader(proc.stdout), (m) => m.type === "response" && m.id === "1");
      expect(await childExists()).toBe(true);
      await closeTree(proc.pid);
      await proc.exited;
      expect(await childExists()).toBe(false);
    } finally {
      await closeTree(proc.pid);
    }
  }, 20_000);
});

async function childExists(): Promise<boolean> {
  const output = Bun.spawn(
    ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'bun.exe' -and $_.CommandLine -like '*rigwell-adapter-test-child*' } | Select-Object -ExpandProperty ProcessId"],
    { stdout: "pipe", stderr: "ignore" },
  );
  const text = await new Response(output.stdout).text();
  await output.exited;
  return text.trim().length > 0;
}
