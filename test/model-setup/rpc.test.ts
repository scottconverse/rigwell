// The model-setup daemon methods: local catalog, a CLI sign-in that starts, polls and cancels,
// and a connection URL that carries credentials being refused. Fake fetch and fake spawn only.
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorCodes } from "../../src/protocol/rpc.ts";
import { discoverLocalServers } from "../../src/model-setup/core/local-discovery.ts";
import { CliSignIn } from "../../src/model-setup/core/cli-signin.ts";
import { createModelSetupMethods, readCodexModel } from "../../src/model-setup/rpc.ts";

const json = (body: unknown) => ({
  ok: true,
  status: 200,
  headers: { get: () => "application/json" },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** Only the LM Studio port answers; the other default ports refuse, as they would on a bare machine. */
const localFetch = (async (url: string) => {
  if (url === "http://127.0.0.1:1234/v1/models") return json({ data: [{ id: "qwen3-8b" }, { id: "granite-3b" }] });
  if (url === "http://127.0.0.1:1234/api/v0/models") return json({ data: [{ id: "qwen3-8b", state: "loaded", type: "llm" }] });
  throw new Error("refused");
}) as any;

function fakeChild() {
  const child = new EventEmitter() as any;
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; return true; };
  child.unref = () => {};
  return child;
}

function methods(options: { signedIn?: () => boolean; acpModels?: (command: string[]) => Promise<any> } = {}) {
  const child = fakeChild();
  const spawns: { command: string; args: string[] }[] = [];
  let clock = 1_000;
  const cli = new CliSignIn({
    probe: async () => ({ signedIn: options.signedIn?.() ?? false }),
    spawnFn: (command, args) => { spawns.push({ command, args }); return child; },
    now: () => clock,
    pollIntervalMs: 0,
    platform: "linux",
    env: { PATH: "/usr/local/bin", HOME: "/home/tester" },
    exists: (candidate) => candidate === "/usr/local/bin/claude",
  });
  const discovered: string[] = [];
  const discoveredOptions: string[] = [];
  const pullCalls: { method: string; args: unknown[] }[] = [];
  const acpCalls: string[][] = [];
  const pulls = new Map<number, any>();
  let nextPull = 1;
  const ollamaPull = {
    start: async (baseUrl: string, model: string) => {
      pullCalls.push({ method: "start", args: [baseUrl, model] });
      const state = { id: nextPull++, baseUrl, model, status: "starting" as const, detail: "Starting the model pull…" };
      pulls.set(state.id, state);
      return state;
    },
    poll: (id: number) => {
      pullCalls.push({ method: "poll", args: [id] });
      return pulls.get(id) ?? null;
    },
    cancel: (id: number) => {
      pullCalls.push({ method: "cancel", args: [id] });
      const state = pulls.get(id);
      if (state) state.status = "cancelled";
      return state ?? null;
    },
  };
  const handle = createModelSetupMethods({
    catalog: (force) => discoverLocalServers({ fetchFn: localFetch, includeDefaults: true, now: () => 1 }),
    cli,
    ollamaSignIn: { start: async () => null as any, poll: () => null, cancel: () => null },
    ollamaPull,
    ollamaStatus: async () => ({ running: false, baseUrl: "http://127.0.0.1:11434" }),
    discover: async (connection) => { discoveredOptions.push(connection.baseUrl); return ["from-server"]; },
    test: async () => ({ ok: true, message: "ok", capabilities: { chatCompletions: true, responses: null, modelDiscovery: null }, latencyMs: 1 }),
    cliModels: (provider) => (provider === "claude" ? ["sonnet", "opus", "haiku"] : ["gpt-5-codex"]),
    acpModels: async (command) => {
      acpCalls.push(command);
      if (options.acpModels) return options.acpModels(command);
      return { models: [{ id: "fixture-a" }, { id: "fixture-b", name: "Fixture B" }], currentModel: "fixture-a", configOptions: [{ id: "effort", currentValue: "default", options: [{ value: "low" }, { value: "high" }] }] };
    },
    secret: (name) => (name === "saved-key" ? "sk-stored" : undefined),
    savedCustomModels: () => [
      { provider: "generic-chat-completion-api", baseUrl: "https://models.example.com/v1", model: "big", apiKey: "keychain:secret:saved-key" },
    ],
  });
  return { handle, child, spawns, discovered, discoveredOptions, pullCalls, acpCalls, advance: (ms: number) => { clock += ms; } };
}

describe("model_setup_* daemon methods", () => {
  test("catalog returns the servers found on this machine", async () => {
    const { handle } = methods();
    const r = await handle("model_setup_catalog", {});
    expect(r.handled).toBe(true);
    const catalog = (r as { result: any }).result;
    expect(catalog.servers.map((s: any) => [s.kind, s.baseUrl])).toEqual([["lmstudio", "http://127.0.0.1:1234/v1"]]);
    expect(catalog.servers[0].models[0]).toMatchObject({ id: "qwen3-8b", loaded: true });
  });

  test("a Claude sign-in starts, polls while open, then cancels", async () => {
    const { handle, child, spawns } = methods();
    const started = (await handle("model_setup_cli_start", { provider: "claude" }) as { result: any }).result;
    expect(started).toMatchObject({ id: 1, provider: "claude", status: "starting" });
    expect(spawns[0]).toMatchObject({ args: ["auth", "login", "--claudeai"] });

    child.stdout.emit("data", "Opening https://claude.ai/oauth/authorize?code=abc\n");
    const open = (await handle("model_setup_cli_poll", { id: 1 }) as { result: any }).result;
    expect(open).toMatchObject({ status: "awaiting_user", url: "https://claude.ai/oauth/authorize?code=abc" });

    const cancelled = (await handle("model_setup_cli_cancel", { id: 1 }) as { result: any }).result;
    expect(cancelled).toMatchObject({ id: 1, status: "cancelled" });
    expect(child.killed).toBe(true);
  });

  test("a sign-in that completes on the CLI side polls to done", async () => {
    let signedIn = false;
    const { handle } = methods({ signedIn: () => signedIn });
    const started = (await handle("model_setup_cli_start", { provider: "claude" }) as { result: any }).result;
    expect(started.status).toBe("starting");
    signedIn = true;
    const done = (await handle("model_setup_cli_poll", { id: started.id }) as { result: any }).result;
    expect(done.status).toBe("done");
  });

  test("discover refuses a URL that carries credentials", async () => {
    const { handle, discoveredOptions } = methods();
    let failure: any;
    try {
      await handle("model_setup_discover", { baseUrl: "http://user:secret@127.0.0.1:1234/v1" });
    } catch (e) { failure = e; }
    expect(failure?.code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(String(failure?.message)).toContain("must not include credentials");
    expect(discoveredOptions).toEqual([]);
  });

  test("discover uses a stored secret by name and never returns it", async () => {
    const { handle } = methods();
    const r = await handle("model_setup_discover", { baseUrl: "https://models.example.com/v1", apiKeySecretName: "saved-key" });
    expect(r).toEqual({ handled: true, result: { models: ["from-server"] } });
    const missing = await handle("model_setup_discover", { baseUrl: "https://models.example.com/v1", apiKeySecretName: "absent" }).catch((e) => e);
    expect((missing as any).code).toBe(ErrorCodes.INVALID_PARAMS);
  });

  test("a stored secret is never sent to a URL it was not saved with", async () => {
    const { handle, discoveredOptions } = methods();
    const elsewhere = await handle("model_setup_discover", { baseUrl: "https://evil.example.com/v1", apiKeySecretName: "saved-key" }).catch((e) => e);
    expect((elsewhere as any).code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(String((elsewhere as any).message)).toContain("different address");
    // A trailing slash is the same address after normalization.
    const same = await handle("model_setup_discover", { baseUrl: "https://models.example.com/v1/", apiKeySecretName: "saved-key" });
    expect(same).toEqual({ handled: true, result: { models: ["from-server"] } });
    expect(discoveredOptions).toEqual(["https://models.example.com/v1"]);
  });

  test("a typed key is still accepted for an unsaved connection", async () => {
    const { handle } = methods();
    const r = await handle("model_setup_discover", { baseUrl: "https://new.example.com/v1", apiKey: "sk-typed" });
    expect(r).toEqual({ handled: true, result: { models: ["from-server"] } });
  });

  test("cli models: Claude aliases, Codex's configured model, and a refused provider", async () => {
    const { handle } = methods();
    const claude = await handle("model_setup_cli_models", { provider: "claude" });
    expect(claude).toEqual({ handled: true, result: { models: ["sonnet", "opus", "haiku"] } });
    const codex = await handle("model_setup_cli_models", { provider: "codex" });
    expect(codex).toEqual({ handled: true, result: { models: ["gpt-5-codex"] } });
    const bad = await handle("model_setup_cli_models", { provider: "other" }).catch((e) => e);
    expect((bad as any).code).toBe(ErrorCodes.INVALID_PARAMS);
  });

  test("ollama pull starts, polls and cancels a model update", async () => {
    const { handle, pullCalls } = methods();
    const started = (await handle("model_setup_ollama_pull_start", {
      baseUrl: "http://127.0.0.1:11434/v1/",
      model: "fake-model:latest",
    }) as { result: any }).result;
    expect(started).toMatchObject({
      id: 1, baseUrl: "http://127.0.0.1:11434/v1", model: "fake-model:latest", status: "starting",
    });
    const polled = (await handle("model_setup_ollama_pull_poll", { id: 1 }) as { result: any }).result;
    expect(polled.status).toBe("starting");
    const cancelled = (await handle("model_setup_ollama_pull_cancel", { id: 1 }) as { result: any }).result;
    expect(cancelled.status).toBe("cancelled");
    expect(pullCalls).toEqual([
      { method: "start", args: ["http://127.0.0.1:11434/v1", "fake-model:latest"] },
      { method: "poll", args: [1] },
      { method: "cancel", args: [1] },
    ]);
  });

  test("ollama pull rejects bad URLs, missing model names and invalid ids", async () => {
    const { handle } = methods();
    const creds = await handle("model_setup_ollama_pull_start", { baseUrl: "http://user:secret@127.0.0.1:11434/v1", model: "m" }).catch((e) => e);
    expect((creds as any).code).toBe(ErrorCodes.INVALID_PARAMS);
    expect(String((creds as any).message)).toContain("must not include credentials");
    const missing = await handle("model_setup_ollama_pull_start", { baseUrl: "http://127.0.0.1:11434/v1" }).catch((e) => e);
    expect((missing as any).code).toBe(ErrorCodes.INVALID_PARAMS);
    const badId = await handle("model_setup_ollama_pull_poll", { id: 0 }).catch((e) => e);
    expect((badId as any).code).toBe(ErrorCodes.INVALID_PARAMS);
  });

  test("readCodexModel reads only the model line from config.toml", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-home-"));
    try {
      const toml = ['approval_policy = "never"', 'model = "gpt-5-codex"', "[profiles.x]", 'model = "other"', ""].join("\n");
      writeFileSync(join(dir, "config.toml"), toml);
      expect(readCodexModel({ CODEX_HOME: dir })).toEqual(["gpt-5-codex"]);
      writeFileSync(join(dir, "config.toml"), "# no model here\n");
      expect(readCodexModel({ CODEX_HOME: dir })).toEqual([]);
      writeFileSync(join(dir, "config.toml"), ["approval_policy = \"never\"", "[profiles.x]", "model = \"other\"", ""].join("\n"));
      expect(readCodexModel({ CODEX_HOME: dir })).toEqual([]);
      expect(readCodexModel({ CODEX_HOME: join(dir, "missing") })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the sign-in spawns the same executable its finder names", async () => {
    const child = fakeChild();
    const spawned: string[] = [];
    const cli = new CliSignIn({
      probe: async () => ({ signedIn: false }),
      findBinary: () => ({ ok: true, bin: "/native/claude.exe" }),
      spawnFn: (command) => { spawned.push(command); return child; },
      platform: "linux",
      env: {},
    });
    const started = await cli.start("claude");
    expect(started.status).toBe("starting");
    expect(spawned).toEqual(["/native/claude.exe"]);
  });

  test("model_setup_acp_models validates the command argv and returns discovered models and config options", async () => {
    const { handle, acpCalls } = methods();
    for (const bad of [{}, { command: [] }, { command: "rigwell acp" }, { command: ["rigwell", ""] }, { command: ["rigwell", 3] }]) {
      await expect(handle("model_setup_acp_models", bad)).rejects.toMatchObject({ code: ErrorCodes.INVALID_PARAMS });
    }
    expect(acpCalls).toEqual([]);
    const r = (await handle("model_setup_acp_models", { command: ["rigwell", "acp"] })) as { handled: boolean; result: any };
    expect(r.handled).toBe(true);
    expect(acpCalls).toEqual([["rigwell", "acp"]]);
    expect(r.result.models.map((m: any) => m.id)).toEqual(["fixture-a", "fixture-b"]);
    expect(r.result.currentModel).toBe("fixture-a");
    expect(r.result.configOptions[0]).toMatchObject({ id: "effort", currentValue: "default", options: [{ value: "low" }, { value: "high" }] });
  });

  test("model_setup_acp_models surfaces discovery failures as errors", async () => {
    const { handle } = methods({ acpModels: async () => { throw new Error("ACP agent exited with code 1: boom"); } });
    await expect(handle("model_setup_acp_models", { command: ["bad-agent"] })).rejects.toThrow(/exited with code 1: boom/);
  });

  test("unknown methods are not handled", async () => {
    const { handle } = methods();
    expect(await handle("something_else", {})).toEqual({ handled: false });
  });
});
