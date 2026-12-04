import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSessionInitParams,
  parseExecModeFlags,
  resolvePrompt,
  runExecJson,
  runExecStreamJson,
  runListTools,
} from "../../src/cli/exec-modes.ts";
import { startFakeAnthropic, type FakeServer } from "../fakes/fake-anthropic.ts";

let origHome: string | undefined;
let tmpHome: string;
let tmpRepo: string;
let server: FakeServer | undefined;

function writeSettings(home: string, url: string) {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify(
      {
        customModels: [
          {
            model: "fake-anthropic",
            displayName: "FakeClaude",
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

beforeEach(() => {
  origHome = process.env.RIGWELL_HOME;
  tmpHome = mkdtempSync(join(tmpdir(), "rigwell-exec-modes-home-"));
  tmpRepo = mkdtempSync(join(tmpdir(), "rigwell-exec-modes-repo-"));
  writeFileSync(join(tmpRepo, "hello.txt"), "hello world\n");
  process.env.RIGWELL_HOME = tmpHome;
});

afterEach(async () => {
  if (server) {
    server.stop();
    server = undefined;
  }
  if (origHome === undefined) delete process.env.RIGWELL_HOME;
  else process.env.RIGWELL_HOME = origHome;
  try { rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  try { rmSync(tmpRepo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
});

describe("parseExecModeFlags & buildSessionInitParams", () => {
  test("parses all new flags including comma-separated and repeated tool flags", () => {
    const { flags, rest } = parseExecModeFlags([
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
      "--only-tools",
      "Read,Grep",
      "--only-tools",
      "MCP:github/list_issues",
      "--add-tools",
      "ApplyPatch",
      "--remove-tools",
      "Execute,MCP:slack",
      "--append-system-prompt",
      "Be concise.",
      "--append-system-prompt-file",
      "extra.txt",
      "-f",
      "prompt.md",
      "--worktree",
      "feat/cli-modes",
      "--disable-builtin-skills",
      "extra-arg",
    ]);

    expect(flags.outputFormat).toBe("stream-json");
    expect(flags.inputFormat).toBe("stream-json");
    expect(flags.onlyTools).toEqual(["Read", "Grep", "MCP:github/list_issues"]);
    expect(flags.addTools).toEqual(["ApplyPatch"]);
    expect(flags.removeTools).toEqual(["Execute", "MCP:slack"]);
    expect(flags.appendSystemPrompt).toBe("Be concise.");
    expect(flags.appendSystemPromptFile).toBe("extra.txt");
    expect(flags.promptFile).toBe("prompt.md");
    expect(flags.worktree).toBe("feat/cli-modes");
    expect(flags.disableBuiltinSkills).toBe(true);
    expect(rest).toEqual(["extra-arg"]);
  });

  test("rejects invalid output-format and mismatched stream-jsonrpc", () => {
    expect(() => parseExecModeFlags(["--output-format", "xml"])).toThrow(/--output-format/);
    expect(() => parseExecModeFlags(["--input-format", "stream-jsonrpc", "--output-format", "json"])).toThrow(/stream-jsonrpc/);
  });

  test("buildSessionInitParams maps tool filters, MCP selectors, system prompt append, worktree, and builtin skills", () => {
    const spFile = join(tmpRepo, "append.txt");
    writeFileSync(spFile, "Follow strict TypeScript rules.\n");

    const params = buildSessionInitParams(
      {
        cwd: tmpRepo,
        onlyTools: ["Read", "MCP:github/list_issues"],
        addTools: ["ApplyPatch"],
        removeTools: ["Execute", "MCP:slack"],
        appendSystemPrompt: "Be concise.",
        appendSystemPromptFile: spFile,
        worktree: "feat/demo",
        disableBuiltinSkills: true,
      },
      ["Read", "Execute", "github__list_issues", "slack__post_message", "slack__list_channels"],
    );

    expect(params.restrictToolIds).toEqual(["Read", "github__list_issues"]);
    expect(params.additionalToolIds).toEqual(["ApplyPatch"]);
    expect(params.disabledToolIds).toEqual(["Execute", "slack__post_message", "slack__list_channels"]);
    expect(params.systemPrompt).toEqual({
      type: "preset",
      append: "Be concise.\n\nFollow strict TypeScript rules.",
    });
    expect(params.worktree).toEqual({ enabled: true, branch: "feat/demo" });
    expect(params.disableBuiltinSkills).toBe(true);

    const wtTrue = buildSessionInitParams({ cwd: tmpRepo, worktree: true });
    expect(wtTrue.worktree).toEqual({ enabled: true });
  });
});

describe("resolvePrompt", () => {
  test("reads prompt from -f/--file", async () => {
    const pFile = join(tmpRepo, "task.txt");
    writeFileSync(pFile, "Explain hello.txt\n");
    const prompt = await resolvePrompt({ cwd: tmpRepo, promptFile: pFile, stdinIsTTY: true });
    expect(prompt).toBe("Explain hello.txt");
  });

  test("reads prompt from piped stdin when no positional prompt or file is given", async () => {
    const prompt = await resolvePrompt({ cwd: tmpRepo, stdin: "Summarize this repo\n" });
    expect(prompt).toBe("Summarize this repo");
  });

  test("does not read stdin when inputFormat is stream-json", async () => {
    const prompt = await resolvePrompt({ cwd: tmpRepo, inputFormat: "stream-json", stdin: '{"text":"hi"}\n' });
    expect(prompt).toBeUndefined();
  });
});

describe("runListTools", () => {
  test("lists tools as JSON and applies --only-tools, --add-tools, --remove-tools, and MCP selectors", async () => {
    let out = "";
    const code = await runListTools({
      cwd: tmpRepo,
      auto: "high",
      outputFormat: "json",
      addTools: ["ApplyPatch"],
      onlyTools: ["Read", "ApplyPatch", "MCP:github"],
      removeTools: ["MCP:github/delete_repo"],
      mcpTools: [
        { server: "github", tool: "list_issues", description: "List issues" },
        { server: "github", tool: "delete_repo", description: "Delete repo" },
        { server: "slack", tool: "post", description: "Post message" },
      ],
      stdout: (s) => {
        out += s;
      },
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { tools: Array<{ id: string; source: string }> };
    const ids = parsed.tools.map((t) => t.id);
    expect(ids).toContain("Read");
    expect(ids).toContain("ApplyPatch");
    expect(ids).toContain("github__list_issues");
    expect(ids).not.toContain("github__delete_repo");
    expect(ids).not.toContain("slack__post");
    expect(ids).not.toContain("Execute");
  });

  test("lists tools in human-readable format by default", async () => {
    let out = "";
    const code = await runListTools({
      cwd: tmpRepo,
      onlyTools: ["Read"],
      stdout: (s) => {
        out += s;
      },
    });
    expect(code).toBe(0);
    expect(out).toContain("Read");
    expect(out).toContain("[read, native]");
  });
});

describe("runExecJson", () => {
  test("emits a single JSON result object with toolCalls, usage, and appended system prompt", async () => {
    let seenSystem = "";
    server = await startFakeAnthropic([
      (body: any) => {
        seenSystem = JSON.stringify(body.system ?? "");
        return {
          text: "Reading file.",
          toolCalls: [{ id: "toolu_read_1", name: "Read", input: { path: "hello.txt" } }],
          usage: { input: 20, output: 10 },
        };
      },
      () => ({
        text: "The file says hello world.",
        usage: { input: 30, output: 12 },
      }),
    ]);
    writeSettings(tmpHome, server.url);

    const promptFile = join(tmpRepo, "prompt.txt");
    writeFileSync(promptFile, "Read hello.txt and report its contents.");
    const appendFile = join(tmpRepo, "sys-extra.txt");
    writeFileSync(appendFile, "MARKER_FROM_SYSTEM_PROMPT_FILE");

    let out = "";
    const code = await runExecJson({
      cwd: tmpRepo,
      auto: "low",
      outputFormat: "json",
      promptFile,
      appendSystemPrompt: "MARKER_FROM_FLAG",
      appendSystemPromptFile: appendFile,
      retryBaseDelayMs: 1,
      stdout: (s) => {
        out += s;
      },
      log: () => {},
    });

    expect(code).toBe(0);
    expect(seenSystem).toContain("MARKER_FROM_FLAG");
    expect(seenSystem).toContain("MARKER_FROM_SYSTEM_PROMPT_FILE");

    const lines = out.trim().split("\n");
    expect(lines.length).toBe(1);
    const result = JSON.parse(lines[0]!);
    expect(result.type).toBe("result");
    expect(typeof result.sessionId).toBe("string");
    expect(result.sessionId.length).toBeGreaterThan(0);
    expect(result.text).toContain("Reading file.");
    expect(result.text).toContain("The file says hello world.");
    expect(result.reason).toBe("completed");
    expect(result.isError).toBe(false);
    expect(result.toolCalls.length).toBe(1);
    expect(result.toolCalls[0].toolUseId).toBe("toolu_read_1");
    expect(result.toolCalls[0].name).toBe("Read");
    expect(result.toolCalls[0].isError).toBe(false);
    expect(result.usage).toBeTruthy();
    expect(typeof result.durationMs).toBe("number");
  });
});

describe("runExecStreamJson", () => {
  test("emits NDJSON events for a single-turn stream-json run", async () => {
    server = await startFakeAnthropic([
      () => ({
        text: "Checking file.",
        toolCalls: [{ id: "toolu_s_1", name: "Read", input: { path: "hello.txt" } }],
      }),
      () => ({
        text: "Done reading.",
      }),
    ]);
    writeSettings(tmpHome, server.url);

    let out = "";
    const code = await runExecStreamJson({
      cwd: tmpRepo,
      auto: "low",
      outputFormat: "stream-json",
      prompt: "Read hello.txt",
      retryBaseDelayMs: 1,
      stdout: (s) => {
        out += s;
      },
      log: () => {},
    });

    expect(code).toBe(0);
    const events = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

    const init = events.find((e) => e.type === "system" && e.subtype === "init");
    expect(init).toBeTruthy();
    expect(init.sessionId).toBeTruthy();
    expect(init.autonomyLevel).toBe("low");

    const assistantDeltas = events.filter((e) => e.type === "assistant");
    expect(assistantDeltas.length).toBeGreaterThan(0);
    expect(assistantDeltas.map((e) => e.textDelta).join("")).toContain("Done reading.");

    const toolCall = events.find((e) => e.type === "tool_call" && e.toolUseId === "toolu_s_1");
    expect(toolCall).toBeTruthy();
    expect(toolCall.name).toBe("Read");
    expect(toolCall.input).toEqual({ path: "hello.txt" });

    const toolResult = events.find((e) => e.type === "tool_result" && e.toolUseId === "toolu_s_1");
    expect(toolResult).toBeTruthy();
    expect(toolResult.isError).toBe(false);

    const result = events.find((e) => e.type === "result");
    expect(result).toBeTruthy();
    expect(result.reason).toBe("completed");
    expect(result.isError).toBe(false);
    expect(typeof result.durationMs).toBe("number");
  });

  test("handles multi-turn NDJSON input with --input-format stream-json", async () => {
    server = await startFakeAnthropic([
      () => ({ text: "First reply." }),
      () => ({ text: "Second reply." }),
    ]);
    writeSettings(tmpHome, server.url);

    let out = "";
    const ndjsonIn = [
      JSON.stringify({ type: "user", text: "Turn one" }),
      JSON.stringify({ type: "user", message: { content: "Turn two" } }),
    ].join("\n") + "\n";

    const code = await runExecStreamJson({
      cwd: tmpRepo,
      inputFormat: "stream-json",
      outputFormat: "stream-json",
      stdin: ndjsonIn,
      retryBaseDelayMs: 1,
      stdout: (s) => {
        out += s;
      },
      log: () => {},
    });

    expect(code).toBe(0);
    const events = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const results = events.filter((e) => e.type === "result");
    expect(results.length).toBe(2);
    expect(results[0].text).toBe("First reply.");
    expect(results[1].text).toBe("Second reply.");
    expect(results[0].sessionId).toBe(results[1].sessionId);
  });
});
