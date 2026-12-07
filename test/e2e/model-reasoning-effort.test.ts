// Regression tests for customModels[].reasoningEffort precedence (0.6.2).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeOpenAI } from "../fakes/fake-openai.ts";
import type { FakeServer } from "../fakes/types.ts";
import { RpcChild, makeRepo } from "./helpers.ts";

const servers: FakeServer[] = [];
afterAll(() => servers.forEach((s) => s.stop()));

function makeSettingsHome(url: string) {
  const home = mkdtempSync(join(tmpdir(), "rigwell-effort-home-"));
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      customModels: [
        {
          displayName: "Local Low",
          provider: "generic-chat-completion-api",
          model: "local-low",
          baseUrl: url,
          apiKey: "ollama",
          reasoningEffort: "low",
        },
        {
          displayName: "Cloud Default",
          provider: "generic-chat-completion-api",
          model: "cloud-default",
          baseUrl: url,
          apiKey: "test-key",
        },
      ],
      sessionDefaultSettings: {
        model: "custom:Cloud-Default-1",
        reasoningEffort: "high",
      },
    }),
  );
  return home;
}

describe("customModels[].reasoningEffort precedence", () => {
  test("honors customModels[].reasoningEffort over sessionDefaultSettings.reasoningEffort on initialize_session", async () => {
    const server = await startFakeOpenAI([{ text: "ok" }]);
    servers.push(server);
    const repo = makeRepo();
    const home = makeSettingsHome(server.url);
    const c = new RpcChild(["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc"], {
      cwd: repo,
      env: { RIGWELL_HOME: home },
    });
    const init = (await c.call("initialize_session", {
      machineId: "default",
      cwd: repo,
      modelId: "custom:Local-Low-0",
    })) as { settings: { modelId: string; reasoningEffort: string } };
    expect(init.settings.modelId).toBe("custom:Local-Low-0");
    expect(init.settings.reasoningEffort).toBe("low");

    await c.call("add_user_message", { text: "hello", messageId: "m1" });
    await c.turnCompleted();
    await c.close();

    expect(server.requests.length).toBeGreaterThanOrEqual(1);
    expect((server.requests[0] as Record<string, unknown>).reasoning_effort).toBe("low");
  });

  test("explicit initialize_session reasoningEffort still overrides customModels[].reasoningEffort", async () => {
    const server = await startFakeOpenAI([{ text: "ok" }]);
    servers.push(server);
    const repo = makeRepo();
    const home = makeSettingsHome(server.url);
    const c = new RpcChild(["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc"], {
      cwd: repo,
      env: { RIGWELL_HOME: home },
    });
    const init = (await c.call("initialize_session", {
      machineId: "default",
      cwd: repo,
      modelId: "custom:Local-Low-0",
      reasoningEffort: "medium",
    })) as { settings: { reasoningEffort: string } };
    await c.close();
    expect(init.settings.reasoningEffort).toBe("medium");
  });

  test("falls back to sessionDefaultSettings.reasoningEffort when custom model omits reasoningEffort, and switches on model change", async () => {
    const server = await startFakeOpenAI([{ text: "ok" }]);
    servers.push(server);
    const repo = makeRepo();
    const home = makeSettingsHome(server.url);
    const c = new RpcChild(["exec", "--input-format", "stream-jsonrpc", "--output-format", "stream-jsonrpc"], {
      cwd: repo,
      env: { RIGWELL_HOME: home },
    });
    const init = (await c.call("initialize_session", {
      machineId: "default",
      cwd: repo,
      modelId: "custom:Cloud-Default-1",
    })) as { settings: { reasoningEffort: string } };
    expect(init.settings.reasoningEffort).toBe("high");

    // Switching to Local-Low-0 without an explicit reasoningEffort picks up its per-model effort ("low").
    await c.call("update_session_settings", { modelId: "custom:Local-Low-0" });
    const notes = c.messages.filter((m) => m.type === "notification" && m.params?.notification?.type === "settings_updated");
    const latest = notes[notes.length - 1]?.params?.notification?.settings as { modelId: string; reasoningEffort: string } | undefined;
    expect(latest?.modelId).toBe("custom:Local-Low-0");
    expect(latest?.reasoningEffort).toBe("low");

    await c.call("add_user_message", { text: "after switch", messageId: "m2" });
    await c.turnCompleted();
    await c.close();
    expect((server.requests[0] as Record<string, unknown>).reasoning_effort).toBe("low");
  });
});
