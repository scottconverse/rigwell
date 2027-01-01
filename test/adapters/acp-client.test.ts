import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpClientAdapter, selectAcpPermissionOption } from "../../src/adapters/acp-client.ts";
import { createAdapter } from "../../src/adapters/index.ts";
import type { ModelConfig, ModelRequest, StreamEvent } from "../../src/core/types.ts";
import { validateCustomModels } from "../../src/storage/models.ts";
import { startFakeOpenAI } from "../fakes/fake-openai.ts";

const cleanupDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

function makeRequest(model: ModelConfig, text: string, extra: Partial<ModelRequest> = {}): ModelRequest {
  return {
    model,
    sessionId: "acp-client-test-session",
    system: ["Be concise."],
    tools: [],
    messages: [
      {
        id: "u1",
        role: "user",
        content: [{ type: "text", text }],
      },
    ],
    maxOutputTokens: 256,
    ...extra,
  };
}

/** Write a tiny Bun ACP stdio stub server that tests permission bridging, tool metrics, and cancellation. */
function writeStubAcpServer(dir: string): string {
  const script = path.join(dir, "stub-acp.ts");
  writeFileSync(
    script,
    `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj: unknown) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPermResolve: ((v: any) => void) | undefined;
let cancelled = false;

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined) {
    pendingPermResolve?.(msg.result);
    pendingPermResolve = undefined;
    return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "stub-acp", version: "1.0.0" } } });
    return;
  }
  if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "stub-sess-1" } });
    return;
  }
  if (msg.method === "session/cancel") {
    cancelled = true;
    return;
  }
  if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text ?? "";
    if (text.includes("SLOW_CANCEL")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "starting..." } } } });
      await new Promise((r) => setTimeout(r, 5000));
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
      return;
    }
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-sess-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", name: "Edit", rawInput: { path: "foo.ts" }, status: "in_progress" } } });
    const perm = await new Promise<any>((resolve) => {
      pendingPermResolve = resolve;
      send({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: {
          sessionId: "stub-sess-1",
          toolCall: { name: "Edit", rawInput: { path: "foo.ts" } },
          options: [
            { optionId: "proceed_once", name: "Allow once", kind: "allow_once" },
            { optionId: "cancel", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });
    const chosen = perm?.outcome?.optionId ?? perm?.outcome?.outcome ?? "unknown";
    const allowed = chosen === "proceed_once";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: allowed ? "completed" : "failed", isError: !allowed } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "decision=" + chosen } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    "utf8",
  );
  return script;
}

/** Write an ACP stub that exposes a model selector, records the selection, and reports child env key presence. */
function writeSelectingAcpServer(dir: string, mode: "config" | "models" | "retain" | "error"): string {
  const script = path.join(dir, `select-${mode}.ts`);
  writeFileSync(
    script,
    `
import { createInterface } from "node:readline";
const mode = ${JSON.stringify(mode)};
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj: unknown) => process.stdout.write(JSON.stringify(obj) + "\\n");
let selected = "fixture-model-a";
let mcp = null;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "select-stub", version: "1.0.0" } } });
    return;
  }
  if (msg.method === "session/new") {
    mcp = msg.params?.mcpServers ?? null;
    if (mode === "models") {
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "stub-sess-1", models: { availableModels: [{ modelId: "fixture-model-a" }, { modelId: "fixture-model-b" }], currentModelId: selected } } });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "stub-sess-1", configOptions: [{ id: "model", currentValue: selected }] } });
    }
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (mode === "error") { send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "model not available" } }); return; }
    if (mode === "retain") { send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", currentValue: "fixture-model-a" }] } }); return; }
    if (msg.params?.configId !== "model") { send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unexpected config" } }); return; }
    selected = msg.params?.value;
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", currentValue: selected }] } });
    return;
  }
  if (msg.method === "session/set_model") {
    if (mode !== "models") { send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } }); return; }
    selected = msg.params?.modelId;
    send({ jsonrpc: "2.0", id: msg.id, result: { models: { currentModelId: selected } } });
    return;
  }
  if (msg.method === "session/prompt") {
    const keys = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].filter((k) => process.env[k]).join(",") || "none";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "selected=" + selected + ";keys=" + keys + ";mcp=" + JSON.stringify(mcp) } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    "utf8",
  );
  return script;
}

async function collectText(adapter: AcpClientAdapter, req: ModelRequest): Promise<string> {
  let text = "";
  for await (const ev of adapter.stream(req)) {
    if (ev.type === "message_done" && ev.content[0]?.type === "text") text = ev.content[0].text;
  }
  return text;
}

describe("ACP client settings validation and adapter factory", () => {
  test("validateCustomModels accepts executionBackend 'acp' with command array and rejects invalid configs", () => {
    const ok = validateCustomModels({
      customModels: [
        {
          model: "rigwell-local",
          displayName: "Local ACP",
          provider: "generic-chat-completion-api",
          executionBackend: "acp",
          command: ["rigwell", "acp"],
        },
      ],
    });
    expect(ok.problems).toHaveLength(0);
    expect(ok.models).toHaveLength(1);
    expect(ok.models[0]!.executionBackend).toBe("acp");
    expect(ok.models[0]!.command).toEqual(["rigwell", "acp"]);
    expect(createAdapter(ok.models[0]!)).toBeInstanceOf(AcpClientAdapter);

    const missingCmd = validateCustomModels({
      customModels: [
        {
          model: "bad-acp",
          provider: "generic-chat-completion-api",
          executionBackend: "acp",
        },
      ],
    });
    expect(missingCmd.models).toHaveLength(0);
    expect(missingCmd.problems[0]?.message).toContain("non-empty command array");

    const strayCmd = validateCustomModels({
      customModels: [
        {
          model: "direct-http",
          provider: "openai",
          baseUrl: "http://127.0.0.1:4000/v1",
          command: ["echo", "hi"],
        },
      ],
    });
    expect(strayCmd.models).toHaveLength(0);
    expect(strayCmd.problems[0]?.message).toContain("only supported when executionBackend is 'acp'");
  });

  test("selectAcpPermissionOption picks allow_once vs reject_once cleanly", () => {
    const opts = [
      { optionId: "proceed_once", kind: "allow_once" },
      { optionId: "cancel", kind: "reject_once" },
    ];
    expect(selectAcpPermissionOption(opts, true)).toEqual({
      outcome: { outcome: "selected", optionId: "proceed_once" },
    });
    expect(selectAcpPermissionOption(opts, false)).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });
  });
});

describe("AcpClientAdapter permission bridging, tool metrics, and cancellation", () => {
  test("bridges session/request_permission into requestNativePermission (allow, deny, and fail-closed default)", async () => {
    const dir = tempDir("rigwell-acp-stub-");
    const stub = writeStubAcpServer(dir);
    const model: ModelConfig = {
      id: "custom:Stub-ACP-0",
      model: "stub",
      displayName: "Stub ACP",
      provider: "generic-chat-completion-api",
      baseUrl: "",
      executionBackend: "acp",
      command: [process.execPath, "run", stub],
    };
    const adapter = new AcpClientAdapter();

    // 1. Explicit allow
    const allowEvents: StreamEvent[] = [];
    const asked: Array<{ name: string; input: Record<string, unknown> }> = [];
    for await (const ev of adapter.stream(
      makeRequest(model, "Run edit", {
        nativeExecution: {
          cwd: dir,
          readOnly: false,
          skipPermissions: false,
          coordination: {
            tools: () => [],
            call: async () => ({ content: "" }),
            requestNativePermission: async (name, input) => {
              asked.push({ name, input });
              return { behavior: "allow" };
            },
          },
        },
      }),
    )) {
      allowEvents.push(ev);
    }
    expect(asked).toEqual([{ name: "Edit", input: { path: "foo.ts" } }]);
    const allowDone = allowEvents.find((e) => e.type === "message_done");
    expect(allowDone?.type === "message_done" && allowDone.content[0]?.type === "text" && allowDone.content[0].text).toBe("decision=proceed_once");
    const toolMetrics = allowEvents.filter((e) => e.type === "native_tool_metric");
    expect(toolMetrics.map((m) => (m.type === "native_tool_metric" ? `${m.name}:${m.status}` : ""))).toEqual([
      "Edit:started",
      "Edit:success",
    ]);

    // 2. Explicit deny
    const denyEvents: StreamEvent[] = [];
    for await (const ev of adapter.stream(
      makeRequest(model, "Run edit", {
        nativeExecution: {
          cwd: dir,
          readOnly: false,
          skipPermissions: false,
          coordination: {
            tools: () => [],
            call: async () => ({ content: "" }),
            requestNativePermission: async () => ({ behavior: "deny", message: "blocked" }),
          },
        },
      }),
    )) {
      denyEvents.push(ev);
    }
    const denyDone = denyEvents.find((e) => e.type === "message_done");
    expect(denyDone?.type === "message_done" && denyDone.content[0]?.type === "text" && denyDone.content[0].text).toBe("decision=cancel");

    // 3. Fail-closed when no permission handler is provided and skipPermissions is false
    const closedEvents: StreamEvent[] = [];
    for await (const ev of adapter.stream(
      makeRequest(model, "Run edit", {
        nativeExecution: { cwd: dir, readOnly: false, skipPermissions: false },
      }),
    )) {
      closedEvents.push(ev);
    }
    const closedDone = closedEvents.find((e) => e.type === "message_done");
    expect(closedDone?.type === "message_done" && closedDone.content[0]?.type === "text" && closedDone.content[0].text).toBe("decision=cancel");
  });

  test("cancels cleanly via AbortSignal", async () => {
    const dir = tempDir("rigwell-acp-cancel-");
    const stub = writeStubAcpServer(dir);
    const model: ModelConfig = {
      id: "custom:Stub-ACP-0",
      model: "stub",
      displayName: "Stub ACP",
      provider: "generic-chat-completion-api",
      baseUrl: "",
      executionBackend: "acp",
      command: [process.execPath, "run", stub],
    };
    const ac = new AbortController();
    const adapter = new AcpClientAdapter();
    let caught: Error | undefined;
    try {
      for await (const ev of adapter.stream(
        makeRequest(model, "SLOW_CANCEL", {
          signal: ac.signal,
          nativeExecution: { cwd: dir, readOnly: false, skipPermissions: false },
        }),
      )) {
        if (ev.type === "text_delta") {
          ac.abort();
        }
      }
    } catch (e) {
      caught = e as Error;
    }
    expect(caught?.message).toMatch(/cancel/i);
  });
});

describe("AcpClientAdapter model selection", () => {
  const model = (command: string[]): ModelConfig => ({
    id: "custom:Fixture-ACP-0",
    model: "fixture-model-b",
    displayName: "Fixture ACP",
    provider: "generic-chat-completion-api",
    baseUrl: "",
    executionBackend: "acp",
    command,
  });

  test("selects the configured model via session/set_config_option when session/new ignores modelId, and strips inherited API keys", async () => {
    const dir = tempDir("rigwell-acp-select-config-");
    const stub = writeSelectingAcpServer(dir, "config");
    const prevAnthropic = process.env.ANTHROPIC_API_KEY, prevOpenAI = process.env.OPENAI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "fake-only-anthropic";
    process.env.OPENAI_API_KEY = "fake-only-openai";
    try {
      const text = await collectText(new AcpClientAdapter(), makeRequest(model([process.execPath, "run", stub]), "Hello"));
      expect(text).toBe("selected=fixture-model-b;keys=none;mcp=[]");
    } finally {
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAI;
    }
  });

  test("selects the configured model via session/set_model when the agent reports models.currentModelId", async () => {
    const dir = tempDir("rigwell-acp-select-models-");
    const stub = writeSelectingAcpServer(dir, "models");
    const text = await collectText(new AcpClientAdapter(), makeRequest(model([process.execPath, "run", stub]), "Hello"));
    expect(text).toContain("selected=fixture-model-b;");
  });

  test("fails loudly when the agent keeps a different model than configured", async () => {
    const dir = tempDir("rigwell-acp-select-retain-");
    const stub = writeSelectingAcpServer(dir, "retain");
    await expect(collectText(new AcpClientAdapter(), makeRequest(model([process.execPath, "run", stub]), "Hello"))).rejects.toThrow(/kept model fixture-model-a instead of fixture-model-b/);
  });

  test("reports a selector error with the configured model name", async () => {
    const dir = tempDir("rigwell-acp-select-error-");
    const stub = writeSelectingAcpServer(dir, "error");
    await expect(collectText(new AcpClientAdapter(), makeRequest(model([process.execPath, "run", stub]), "Hello"))).rejects.toThrow(/could not select model fixture-model-b: .*model not available/);
  });
});

describe("AcpClientAdapter live round-trip against Rigwell's own ACP server", () => {
  test("drives `rigwell acp` over stdio and streams assistant response", async () => {
    const dir = tempDir("rigwell-acp-roundtrip-");
    const home = tempDir("rigwell-acp-home-");
    const fake = await startFakeOpenAI([{ text: "Hello from Rigwell ACP server!" }]);

    try {
      const settingsPath = path.join(dir, "acp-settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          customModels: [
            {
              model: "fake-acp-model",
              displayName: "Fake ACP Model",
              provider: "openai",
              baseUrl: fake.url,
              apiKey: "sk-test-acp",
            },
          ],
          sessionDefaultSettings: {
            model: "custom:Fake-ACP-Model-0",
          },
        }),
        "utf8",
      );

      const cliMain = path.resolve(import.meta.dir, "../../src/cli/main.ts");
      const model: ModelConfig = {
        id: "custom:Rigwell-ACP-0",
        model: "custom:Fake-ACP-Model-0",
        displayName: "Rigwell ACP",
        provider: "generic-chat-completion-api",
        baseUrl: "",
        executionBackend: "acp",
        command: [process.execPath, "run", cliMain, "acp", "--settings", settingsPath, "--cwd", dir],
      };

      const adapter = new AcpClientAdapter({
        env: { ...process.env, RIGWELL_HOME: home },
      });

      const deltas: string[] = [];
      let doneText = "";
      for await (const ev of adapter.stream(
        makeRequest(model, "Say hello from ACP", {
          nativeExecution: { cwd: dir, readOnly: true, skipPermissions: false },
        }),
      )) {
        if (ev.type === "text_delta") deltas.push(ev.text);
        if (ev.type === "message_done" && ev.content[0]?.type === "text") {
          doneText = ev.content[0].text;
        }
      }

      expect(deltas.join("")).toContain("Hello from Rigwell ACP server!");
      expect(doneText).toContain("Hello from Rigwell ACP server!");
    } finally {
      fake.stop();
    }
  }, 30_000);
});
