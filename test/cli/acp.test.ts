import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAcpServer, RIGWELL_VERSION } from "../../src/cli/acp.ts";
import { startFakeAnthropic, type FakeServer } from "../fakes/fake-anthropic.ts";

let origHome: string | undefined;
let tmpHome: string;
let tmpRepo: string;
let fakeServer: FakeServer | undefined;

function writeSettings(home: string, url: string) {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify(
      {
        customModels: [
          {
            model: "fake-anthropic-1",
            displayName: "ModelOne",
            provider: "anthropic",
            baseUrl: url,
            apiKey: "test-key",
          },
          {
            model: "fake-anthropic-2",
            displayName: "ModelTwo",
            provider: "anthropic",
            baseUrl: url,
            apiKey: "test-key",
          },
        ],
      },
      null,
      2,
    ),
  );
}

function makeHarness(cwd: string) {
  const out: any[] = [];
  let reqId = 0;
  const acp = createAcpServer(
    (line) => {
      for (const raw of line.split("\n")) {
        if (raw.trim()) out.push(JSON.parse(raw));
      }
    },
    { cwd, retryBaseDelayMs: 1, log: () => {} },
  );

  const until = async <T>(pred: () => T | undefined, ms = 15_000): Promise<T> => {
    const t0 = Date.now();
    for (;;) {
      const v = pred();
      if (v !== undefined) return v;
      if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ACP message; got ${JSON.stringify(out)}`);
      await Bun.sleep(5);
    }
  };

  const request = async (method: string, params: Record<string, unknown> = {}) => {
    const id = ++reqId;
    acp.feed(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return until(() => out.find((m) => m.id === id && (m.result !== undefined || m.error !== undefined)));
  };

  const notify = (method: string, params: Record<string, unknown> = {}) => {
    acp.feed(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  };

  return { acp, out, request, notify, until };
}

beforeEach(() => {
  origHome = process.env.RIGWELL_HOME;
  tmpHome = mkdtempSync(join(tmpdir(), "rigwell-acp-home-"));
  tmpRepo = mkdtempSync(join(tmpdir(), "rigwell-acp-repo-"));
  writeFileSync(join(tmpRepo, "note.txt"), "acp test content\n");
  process.env.RIGWELL_HOME = tmpHome;
});

afterEach(async () => {
  if (fakeServer) {
    fakeServer.stop();
    fakeServer = undefined;
  }
  if (origHome === undefined) delete process.env.RIGWELL_HOME;
  else process.env.RIGWELL_HOME = origHome;
  try { rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  try { rmSync(tmpRepo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
});

describe("ACP JSON-RPC 2.0 server", () => {
  test("initialize, session/new, session/list, session/set_mode, session/set_model, session/set_title, session/cancel, session/close", async () => {
    fakeServer = await startFakeAnthropic([() => ({ text: "Hello from ACP." })]);
    writeSettings(tmpHome, fakeServer.url);

    const h = makeHarness(tmpRepo);
    try {
      // 1. initialize
      const initRes = await h.request("initialize", { protocolVersion: 1, clientInfo: { name: "test-client", version: "1.0.0" } });
      expect(initRes.error).toBeUndefined();
      expect(initRes.result.protocolVersion).toBe(1);
      expect(initRes.result.agentInfo).toEqual({ name: "rigwell", version: RIGWELL_VERSION });
      expect(initRes.result.agentCapabilities.loadSession).toBe(true);

      // 2. session/new
      const newRes = await h.request("session/new", { cwd: tmpRepo });
      expect(newRes.error).toBeUndefined();
      const sessionId = newRes.result.sessionId as string;
      expect(typeof sessionId).toBe("string");
      expect(newRes.result.models.availableModels.length).toBe(2);
      expect(newRes.result.modes.currentModeId).toBe("auto");

      const secondModelId = newRes.result.models.availableModels[1].modelId as string;

      // 3. session/set_mode
      const modeRes = await h.request("session/set_mode", { sessionId, modeId: "spec" });
      expect(modeRes.error).toBeUndefined();
      expect(modeRes.result).toEqual({ modeId: "spec" });

      const badModeRes = await h.request("session/set_mode", { sessionId, modeId: "bogus" });
      expect(badModeRes.error).toBeTruthy();

      // 4. session/set_model
      const modelRes = await h.request("session/set_model", { sessionId, modelId: secondModelId });
      expect(modelRes.error).toBeUndefined();
      expect(modelRes.result).toEqual({ modelId: secondModelId });

      // 5. session/set_title
      const titleRes = await h.request("session/set_title", { sessionId, title: "ACP Demo Session" });
      expect(titleRes.error).toBeUndefined();
      expect(titleRes.result).toEqual({ title: "ACP Demo Session" });

      // 6. session/prompt (also makes session visible in session/list)
      const promptRes = await h.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "Say hello" }],
      });
      expect(promptRes.error).toBeUndefined();
      expect(promptRes.result.stopReason).toBe("end_turn");

      const updates = h.out
        .filter((m) => m.method === "session/update" && m.params?.sessionId === sessionId)
        .map((m) => m.params.update);
      expect(updates.some((u) => u.sessionUpdate === "agent_message_chunk")).toBe(true);
      expect(updates.some((u) => u.sessionUpdate === "turn_completed")).toBe(true);

      // 7. session/list
      const listRes = await h.request("session/list", { cwd: tmpRepo });
      expect(listRes.error).toBeUndefined();
      expect(Array.isArray(listRes.result.sessions)).toBe(true);
      expect(listRes.result.sessions.some((s: any) => s.sessionId === sessionId)).toBe(true);

      // 8. session/cancel (as request)
      const cancelRes = await h.request("session/cancel", { sessionId });
      expect(cancelRes.error).toBeUndefined();

      // 9. session/close
      const closeRes = await h.request("session/close", { sessionId });
      expect(closeRes.error).toBeUndefined();
      expect(h.acp.activeSessionIds()).not.toContain(sessionId);

      // Subsequent call on closed session returns error
      const afterClose = await h.request("session/set_title", { sessionId, title: "Nope" });
      expect(afterClose.error).toBeTruthy();
    } finally {
      await h.acp.shutdown();
    }
  });

  test("forwards tool_call and tool_call_update notifications and supports session/fork & session/load", async () => {
    fakeServer = await startFakeAnthropic([
      () => ({
        text: "Reading note.",
        toolCalls: [{ id: "toolu_acp_1", name: "Read", input: { path: "note.txt" } }],
      }),
      () => ({ text: "Read complete." }),
    ]);
    writeSettings(tmpHome, fakeServer.url);

    const h = makeHarness(tmpRepo);
    try {
      const newRes = await h.request("session/new", { cwd: tmpRepo, autonomyLevel: "low" });
      const sessionId = newRes.result.sessionId as string;

      const promptRes = await h.request("session/prompt", { sessionId, prompt: "Read note.txt" });
      expect(promptRes.error).toBeUndefined();
      expect(promptRes.result.stopReason).toBe("end_turn");

      const updates = h.out
        .filter((m) => m.method === "session/update" && m.params?.sessionId === sessionId)
        .map((m) => m.params.update);
      const tc = updates.find((u) => u.sessionUpdate === "tool_call" && u.toolCallId === "toolu_acp_1");
      expect(tc).toBeTruthy();
      expect(tc.name).toBe("Read");
      const tcu = updates.find((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === "toolu_acp_1");
      expect(tcu).toBeTruthy();
      expect(tcu.status).toBe("completed");

      // session/fork
      const forkRes = await h.request("session/fork", { sessionId, title: "Forked ACP" });
      expect(forkRes.error).toBeUndefined();
      const forkedId = forkRes.result.sessionId as string;
      expect(forkedId).not.toBe(sessionId);

      // close original then session/load it back
      await h.request("session/close", { sessionId });
      const loadRes = await h.request("session/load", { sessionId, cwd: tmpRepo });
      expect(loadRes.error).toBeUndefined();
      expect(loadRes.result.sessionId).toBe(sessionId);

      // session/resume on already-open session
      const resumeRes = await h.request("session/resume", { sessionId });
      expect(resumeRes.error).toBeUndefined();
      expect(resumeRes.result.sessionId).toBe(sessionId);
    } finally {
      await h.acp.shutdown();
    }
  });

  test("exposes project memory through ACP extension methods", async () => {
    fakeServer = await startFakeAnthropic([]);
    writeSettings(tmpHome, fakeServer.url);
    const h = makeHarness(tmpRepo);
    try {
      const created = await h.request("session/new", { cwd: tmpRepo });
      const sessionId = created.result.sessionId as string;
      const wrote = await h.request("memory/write", { sessionId, path: "acp.md", content: "# ACP\n\nShared note\n", sources: ["note.txt"] });
      expect(wrote.error).toBeUndefined();
      const listed = await h.request("memory/list", { sessionId });
      expect(listed.error).toBeUndefined();
      expect(listed.result.notes.map((n: any) => n.path)).toContain("acp.md");
      const found = await h.request("memory/search", { sessionId, query: "Shared", mode: "hybrid" });
      expect(found.result.hits.map((n: any) => n.path)).toContain("acp.md");
      const read = await h.request("memory/read", { sessionId, path: "acp.md" });
      expect(read.result.content).toContain("Shared note");
      const audit = await h.request("memory/audit", { sessionId });
      expect(audit.error).toBeUndefined();
      const deleted = await h.request("memory/delete", { sessionId, path: "acp.md", expectedSha256: read.result.sha256 });
      expect(deleted.error).toBeUndefined();
      const trash = await h.request("memory/trash", { sessionId });
      expect(trash.result.entries).toHaveLength(1);
      const restored = await h.request("memory/restore", { sessionId, name: trash.result.entries[0].name });
      expect(restored.result.path).toBe("acp.md");
    } finally {
      await h.acp.shutdown();
    }
  });
});
