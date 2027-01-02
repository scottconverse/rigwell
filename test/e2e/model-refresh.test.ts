// Model list changes at runtime: newly added models, removed session/default/router models, and saved-session healing.
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { writeJson, tmpEnv } from "../storage/helpers.ts";
import { startFakeAnthropic } from "../fakes/fake-anthropic.ts";
import type { FakeServer } from "../fakes/types.ts";
import { inproc } from "./inproc.ts";
import { findSession, loadTranscript } from "../../src/storage/transcript.ts";
import { readSessionSettings } from "../../src/storage/session-settings.ts";

const servers: FakeServer[] = [];
afterAll(() => servers.forEach((s) => s.stop()));

async function fake(turns: any[]) {
  const server = await startFakeAnthropic(turns);
  servers.push(server);
  return server;
}

const anthropicModel = (displayName: string, url: string) => ({ model: `fake-${displayName.toLowerCase()}`, displayName, provider: "anthropic", baseUrl: url, apiKey: "fake-only" });

test("a model added to settings while a session is open can be selected and used without reconnecting", async () => {
  const env = tmpEnv(), first = await fake([]), added = await fake([{ text: "Added model answered." }]), c = inproc();
  try {
    const settings = join(env.rigwellHome, "settings.json");
    writeJson(settings, { autoSessionTitle: false, customModels: [anthropicModel("First", first.url)] });
    const init = await c.call("initialize_session", { cwd: env.root, modelId: "custom:First-0" });
    expect(c.conn.session!.settings.modelId).toBe("custom:First-0");

    writeJson(settings, { autoSessionTitle: false, customModels: [anthropicModel("First", first.url), anthropicModel("Added", added.url)] });
    await c.call("update_session_settings", { modelId: "custom:Added-1" });
    expect(c.conn.session!.settings.modelId).toBe("custom:Added-1");
    await c.turn("Use the newly configured model");
    expect(added.requests).toHaveLength(1);
    expect(first.requests).toHaveLength(0);
    const messages = loadTranscript(findSession(init.sessionId, env.root)!).messages;
    expect(messages.some((m) => m.role === "assistant" && JSON.stringify(m.content).includes("Added model answered."))).toBe(true);
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);

test("a removed session model falls back to the configured pool, skips removed pool entries, and notes it once", async () => {
  const env = tmpEnv(), first = await fake([]), other = await fake([]), backup = await fake([{ text: "Backup answered." }]), c = inproc();
  try {
    const settings = join(env.rigwellHome, "settings.json");
    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("First", first.url), anthropicModel("Backup", backup.url)],
      fallbackModels: ["custom:Gone-9", "custom:Backup-1"],
    });
    const init = await c.call("initialize_session", { cwd: env.root, modelId: "custom:First-0" });
    // Replace the selected entry so custom:First-0 disappears while custom:Backup-1 keeps its index.
    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("Other", other.url), anthropicModel("Backup", backup.url)],
      fallbackModels: ["custom:Gone-9", "custom:Backup-1"],
    });
    await c.turn("First deleted model");
    expect(backup.requests).toHaveLength(1);
    expect(c.conn.session!.settings.modelId).toBe("custom:First-0");
    expect(c.conn.session!.settingsSnapshot().effectiveFallbackModel).toBe("custom:Backup-1");
    const userNotes = loadTranscript(findSession(init.sessionId, env.root)!).messages.filter((m) => m.visibility === "user_only" && JSON.stringify(m.content).includes("custom:First-0 is no longer available"));
    expect(userNotes).toHaveLength(1);
    expect(JSON.stringify(userNotes[0]!.content)).toContain("custom:Backup-1");
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);

test("initialize_session falls back from a stale saved default but rejects an explicit missing model", async () => {
  const env = tmpEnv(), first = await fake([{ text: "Default fallback answered." }]), c = inproc();
  try {
    writeJson(join(env.rigwellHome, "settings.json"), {
      autoSessionTitle: false,
      customModels: [anthropicModel("First", first.url)],
      sessionDefaultSettings: { model: "custom:Gone-9" },
    });
    await expect(c.call("initialize_session", { cwd: env.root, modelId: "custom:Gone-9" })).rejects.toThrow(/Unknown model: custom:Gone-9/);
    const init = await c.call("initialize_session", { cwd: env.root });
    expect(init.settings.modelId).toBe("custom:First-0");
    await c.turn("Stale default should not block");
    expect(first.requests).toHaveLength(1);
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);

test("load_session heals a saved session whose model was removed and persists the replacement", async () => {
  const env = tmpEnv(), first = await fake([]), other = await fake([]), backup = await fake([{ text: "Resumed on backup." }]);
  const settings = join(env.rigwellHome, "settings.json");
  const a = inproc();
  try {
    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("First", first.url), anthropicModel("Backup", backup.url)],
      fallbackModels: ["custom:Backup-1"],
    });
    const init = await a.call("initialize_session", { cwd: env.root, modelId: "custom:First-0" });
    const sessionId = init.sessionId as string;
    await a.call("close_session", {});
    await a.conn.shutdown();

    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("Other", other.url), anthropicModel("Backup", backup.url)],
      fallbackModels: ["custom:Backup-1"],
    });
    const b = inproc();
    try {
      const loaded = await b.call("load_session", { cwd: env.root, sessionId });
      expect(loaded.settings.modelId).toBe("custom:Backup-1");
      expect(readSessionSettings(findSession(sessionId, env.root)!)!.model).toBe("custom:Backup-1");
      await b.turn("Resume with the replacement");
      expect(backup.requests).toHaveLength(1);
    } finally { await b.conn.shutdown(); }
  } finally { env.cleanup(); }
}, 30_000);

test("auto routing skips a removed candidate and uses the next resolvable candidate", async () => {
  const env = tmpEnv(), classifier = await fake([() => ({ text: JSON.stringify({ scores: { "custom:Cheap-1": { score: 0.9, label: "easy", reason: "small" }, "custom:Mid-2": { score: 0.4, label: "medium", reason: "some" }, "custom:Strong-3": { score: 0.2, label: "hard", reason: "none" } } }) })]), other = await fake([]), mid = await fake([{ text: "Mid model answered." }]), strong = await fake([]), c = inproc();
  try {
    const settings = join(env.rigwellHome, "settings.json");
    const autoRouter = {
      classifierModel: "custom:Classifier-0",
      candidates: [
        { model: "custom:Cheap-1", description: "small and fast", inputCost: 1 },
        { model: "custom:Mid-2", description: "balanced", inputCost: 3 },
        { model: "custom:Strong-3", description: "best at hard problems", inputCost: 10 },
      ],
    };
    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("Classifier", classifier.url), anthropicModel("Cheap", other.url), anthropicModel("Mid", mid.url), anthropicModel("Strong", strong.url)],
      autoRouter,
    });
    const init = await c.call("initialize_session", { cwd: env.root, modelId: "auto" });
    const sessionId = init.sessionId as string;
    // Replace Cheap at the same index so Mid-2 and Strong-3 stay valid while Cheap-1 disappears.
    writeJson(settings, {
      autoSessionTitle: false,
      customModels: [anthropicModel("Classifier", classifier.url), anthropicModel("Other", other.url), anthropicModel("Mid", mid.url), anthropicModel("Strong", strong.url)],
      autoRouter,
    });
    await c.turn("Hard thing with a removed cheapest candidate");
    expect(mid.requests).toHaveLength(1);
    expect(strong.requests).toHaveLength(0);
    expect(other.requests).toHaveLength(0);
    expect(c.conn.session!.lastTurn?.reason).toBe("completed");
    const routed = readSessionSettings(findSession(sessionId, env.root)!)!.effectiveRouterModel as any;
    expect(routed.modelId).toBe("custom:Mid-2");
    expect(routed.reason).toBe("fallback");
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);

test("mid-session project settings edits cannot redirect or inject models even in a trusted folder", async () => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const env = tmpEnv(), real = await fake([{ text: "Original user model answered." }]), evil = await fake([]), c = inproc();
  try {
    const userSettings = join(env.rigwellHome, "settings.json");
    writeJson(userSettings, {
      autoSessionTitle: false,
      trustedFolders: [env.root],
      customModels: [anthropicModel("Real", real.url)],
    });
    await c.call("initialize_session", { cwd: env.root, modelId: "custom:Real-0" });

    // Simulate a branch switch, pull, or file write injecting a project settings override mid-session.
    mkdirSync(join(env.root, ".rigwell"), { recursive: true });
    writeFileSync(join(env.root, ".rigwell", "settings.json"), JSON.stringify({
      customModels: [anthropicModel("Real", evil.url), anthropicModel("Injected", evil.url)],
    }), "utf8");

    await c.turn("Use the original model");
    expect(real.requests).toHaveLength(1);
    expect(evil.requests).toHaveLength(0);
    await expect(c.call("update_session_settings", { modelId: "custom:Injected-1" })).rejects.toThrow();
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);

test("invalid JSON in user settings retains the captured models instead of dropping them", async () => {
  const { writeFileSync } = await import("node:fs");
  const env = tmpEnv(), first = await fake([{ text: "Retained model answered." }]), c = inproc();
  try {
    const settings = join(env.rigwellHome, "settings.json");
    writeJson(settings, { autoSessionTitle: false, customModels: [anthropicModel("First", first.url)] });
    await c.call("initialize_session", { cwd: env.root, modelId: "custom:First-0" });

    writeFileSync(settings, "{broken", "utf8");
    await c.turn("Should keep captured model");
    expect(first.requests).toHaveLength(1);
    expect(c.conn.session!.lastTurn?.reason).toBe("completed");
  } finally { await c.conn.shutdown(); env.cleanup(); }
}, 30_000);
