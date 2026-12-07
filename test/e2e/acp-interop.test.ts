// End-to-end stdio interop test for `rigwell acp` (shorthand for `rigwell exec --output-format acp`).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeOpenAI } from "../fakes/fake-openai.ts";
import type { FakeServer } from "../fakes/types.ts";
import { CLI, makeRepo } from "./helpers.ts";

const servers: FakeServer[] = [];
afterAll(() => servers.forEach((s) => s.stop()));

function makeHome(url: string) {
  const home = mkdtempSync(join(tmpdir(), "rigwell-acp-interop-"));
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      customModels: [
        {
          displayName: "Local ACP Test",
          provider: "openai",
          model: "local-acp-test",
          baseUrl: url,
          apiKey: "ollama",
          reasoningEffort: "low",
        },
      ],
    }),
  );
  return home;
}

class AcpClient {
  private proc: ReturnType<typeof Bun.spawn>;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  notifications: any[] = [];

  constructor(cwd: string, home: string) {
    this.proc = Bun.spawn([process.execPath, CLI, "acp", "--cwd", cwd], {
      cwd,
      env: { ...process.env, RIGWELL_HOME: home },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.readLoop();
  }

  private async readLoop() {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (;;) {
          const nl = buf.indexOf("\n");
          if (nl < 0) break;
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: any;
          try { msg = JSON.parse(line); } catch { continue; }
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(`ACP error ${msg.error.code}: ${msg.error.message}`));
            else p.resolve(msg.result);
          } else {
            this.notifications.push(msg);
          }
        }
      }
    } finally {
      for (const p of this.pending.values()) p.reject(new Error("ACP stdout closed"));
      this.pending.clear();
    }
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    (this.proc.stdin as any).write(payload);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`ACP timeout waiting for ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  async close(): Promise<number> {
    try { (this.proc.stdin as any).end(); } catch {}
    return await this.proc.exited;
  }
}

describe("rigwell acp vendor-neutral interop", () => {
  test("supports initialize, session/new, session/set_mode, session/prompt, session/list, and clean close", async () => {
    const server = await startFakeOpenAI([{ text: "ACP interop ready." }]);
    servers.push(server);
    const repo = makeRepo();
    const home = makeHome(server.url);
    const client = new AcpClient(repo, home);

    const init = await client.call("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "acp-interop-test", version: "1.0.0" },
    });
    expect(init.protocolVersion).toBe(1);
    expect(init.agentInfo.name).toBe("rigwell");
    expect(init.agentCapabilities.loadSession).toBe(true);

    const created = await client.call("session/new", { cwd: repo });
    expect(typeof created.sessionId).toBe("string");
    expect(created.sessionId.length).toBeGreaterThan(0);

    await client.call("session/set_mode", { sessionId: created.sessionId, modeId: "spec" });
    await client.call("session/set_mode", { sessionId: created.sessionId, modeId: "auto" });

    const prompted = await client.call("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "Say ready." }],
    });
    expect(prompted.stopReason).toBe("end_turn");

    const listed = await client.call("session/list", { cwd: repo });
    expect(Array.isArray(listed.sessions)).toBe(true);
    expect(listed.sessions.some((s: any) => s.sessionId === created.sessionId)).toBe(true);

    await client.call("session/close", { sessionId: created.sessionId });
    const exitCode = await client.close();
    expect(exitCode).toBe(0);
  });

  test("docs/acp-registry.json matches package.json version and declares rigwell acp command", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../../package.json"), "utf8"));
    const reg = JSON.parse(readFileSync(join(import.meta.dir, "../../docs/acp-registry.json"), "utf8"));
    expect(reg.id).toBe("rigwell");
    expect(reg.version).toBe(pkg.version);
    expect(reg.command).toEqual(["rigwell", "acp"]);
    expect(reg.protocolVersion).toBe(1);
    expect(reg.license).toBe("AGPL-3.0-only");
  });
});
