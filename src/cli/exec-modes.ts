// CLI exec output/input format modes & tool/prompt/file/worktree controls (Tier 1.1 & 1.2).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AutonomyLevel, TokenUsage, Tool } from "../core/types.ts";
import { createConnection, type ConnectionOptions } from "../daemon/connection.ts";
import { loadMcpConfig } from "../mcp/config.ts";
import { mcpLlmName } from "../mcp/manager.ts";
import { fetchIssueByKey, formatIssueContext, hasConfiguredIssueTracker } from "../connectors/issues/index.ts";
import { isFolderTrusted, loadSettings } from "../storage/settings.ts";
import { toolsForSession, type FileEditProfile } from "../tools/registry.ts";

export const VALID_INPUT_FORMATS = ["stream-json", "stream-jsonrpc"] as const;
export const VALID_OUTPUT_FORMATS = ["text", "json", "stream-json", "stream-jsonrpc", "acp"] as const;

export type ExecInputFormat = (typeof VALID_INPUT_FORMATS)[number];
export type ExecOutputFormat = (typeof VALID_OUTPUT_FORMATS)[number];

/** New CLI flags for exec modes and tool/prompt/file/worktree controls. */
export interface ExecModeFlags {
  inputFormat?: ExecInputFormat;
  outputFormat?: ExecOutputFormat;
  listTools?: boolean;
  onlyTools?: string[];
  addTools?: string[];
  removeTools?: string[];
  appendSystemPrompt?: string;
  appendSystemPromptFile?: string;
  promptFile?: string;
  /** Optional Linear/Jira issue key (`ENG-123` or `linear:ENG-123` / `jira:PROJ-42`) to prepend as context. */
  issue?: string;
  worktree?: string | true;
  disableBuiltinSkills?: boolean;
}

/** Full arguments accepted by the exec-mode runners (compatible with main.ts ExecArgs). */
export interface ExecModeArgs extends ExecModeFlags {
  auto?: AutonomyLevel;
  skip?: boolean;
  model?: string;
  cwd: string;
  sessionId?: string;
  settings?: string;
  prompt?: string;
  resume?: string | true;
  fork?: string;
  useSpec?: boolean;
  specModel?: string;
  specEffort?: string;
  machine?: string;
  /** Optional injectable hooks for testing and embedding. */
  stdout?: (chunk: string) => void;
  log?: (msg: string) => void;
  stdin?: AsyncIterable<Uint8Array | string> | string;
  stdinIsTTY?: boolean;
  /** Optional MCP tools to include when listing tools without starting external MCP servers. */
  mcpTools?: Array<{ server: string; tool: string; description?: string; llmName?: string }>;
  /** Optional override for connection retry delay (useful in tests). */
  retryBaseDelayMs?: number;
}

export type ParsedToolSelector =
  | { kind: "exact"; name: string }
  | { kind: "mcp-server"; server: string; prefix: string };

/** Split comma-separated tool flag values and drop blanks. */
export function splitToolList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Parse a tool selector:
 * - `MCP:<server>/<tool>` -> exact `server__tool` (matching `mcpLlmName`)
 * - `MCP:<server>` -> server-wide prefix `<sanitized_server>__`
 * - `<toolName>` -> exact tool name
 */
export function parseToolSelector(raw: string): ParsedToolSelector {
  const s = raw.trim();
  if (s.startsWith("MCP:")) {
    const rest = s.slice(4).trim();
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const server = rest.slice(0, slash).trim();
      const tool = rest.slice(slash + 1).trim();
      if (server && tool) return { kind: "exact", name: mcpLlmName(server, tool) };
    }
    const server = rest;
    const prefix = `${server.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
    return { kind: "mcp-server", server, prefix };
  }
  return { kind: "exact", name: s };
}

/** Returns true if `toolName` matches the given selector (plain name, `MCP:<server>`, or `MCP:<server>/<tool>`). */
export function matchesToolSelector(toolName: string, selector: string): boolean {
  const parsed = parseToolSelector(selector);
  if (parsed.kind === "exact") return toolName === parsed.name;
  return toolName.startsWith(parsed.prefix);
}

/**
 * Normalize/expand tool selectors into Rigwell tool IDs.
 * - `MCP:<server>/<tool>` becomes `mcpLlmName(server, tool)`.
 * - `MCP:<server>` expands to every matching tool in `knownToolNames` when provided,
 *   or preserves `MCP:<server>` if no known tools match.
 */
export function expandToolSelectors(selectors: string[], knownToolNames?: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };
  for (const raw of selectors) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parsed = parseToolSelector(trimmed);
    if (parsed.kind === "exact") {
      add(parsed.name);
    } else if (knownToolNames && knownToolNames.length > 0) {
      const matched = knownToolNames.filter((n) => n.startsWith(parsed.prefix));
      if (matched.length > 0) {
        for (const m of matched) add(m);
      } else {
        add(`MCP:${parsed.server}`);
      }
    } else {
      add(`MCP:${parsed.server}`);
    }
  }
  return out;
}

/** Validate `ExecModeFlags`, throwing an Error with a user-facing message on invalid values. */
export function validateExecModeFlags(flags: ExecModeFlags): ExecModeFlags {
  if (flags.inputFormat !== undefined && !(VALID_INPUT_FORMATS as readonly string[]).includes(flags.inputFormat)) {
    throw new Error(`--input-format must be one of: ${VALID_INPUT_FORMATS.join(", ")}`);
  }
  if (flags.outputFormat !== undefined && !(VALID_OUTPUT_FORMATS as readonly string[]).includes(flags.outputFormat)) {
    throw new Error(`--output-format must be one of: ${VALID_OUTPUT_FORMATS.join(", ")}`);
  }
  if (flags.inputFormat === "stream-jsonrpc" && flags.outputFormat && flags.outputFormat !== "stream-jsonrpc") {
    throw new Error("--input-format stream-jsonrpc requires --output-format stream-jsonrpc");
  }
  if (flags.outputFormat === "stream-jsonrpc" && flags.inputFormat && flags.inputFormat !== "stream-jsonrpc") {
    throw new Error("--output-format stream-jsonrpc requires --input-format stream-jsonrpc");
  }
  if (flags.appendSystemPrompt !== undefined && !flags.appendSystemPrompt.trim()) {
    throw new Error("--append-system-prompt must not be blank");
  }
  if (flags.worktree !== undefined && flags.worktree !== true && !flags.worktree.trim()) {
    throw new Error("--worktree branch name must not be blank");
  }
  return flags;
}

/**
 * Parse new exec-mode flags from an argv array, returning `{ flags, rest }` where `rest`
 * contains any unconsumed arguments (for `main.ts` to handle).
 */
export function parseExecModeFlags(argv: string[]): { flags: ExecModeFlags; rest: string[] } {
  const flags: ExecModeFlags = {};
  const rest: string[] = [];
  const needVal = (flag: string, next: string | undefined): string => {
    if (next === undefined) throw new Error(`${flag} needs a value`);
    return next;
  };
  const pushTools = (key: "onlyTools" | "addTools" | "removeTools", raw: string) => {
    const items = splitToolList(raw);
    if (!items.length) throw new Error(`--${key === "onlyTools" ? "only-tools" : key === "addTools" ? "add-tools" : "remove-tools"} needs at least one tool name`);
    flags[key] = [...(flags[key] ?? []), ...items];
  };

  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === "--input-format") {
      flags.inputFormat = needVal(k, argv[++i]) as ExecInputFormat;
    } else if (k.startsWith("--input-format=")) {
      flags.inputFormat = k.slice("--input-format=".length) as ExecInputFormat;
    } else if (k === "--output-format") {
      flags.outputFormat = needVal(k, argv[++i]) as ExecOutputFormat;
    } else if (k.startsWith("--output-format=")) {
      flags.outputFormat = k.slice("--output-format=".length) as ExecOutputFormat;
    } else if (k === "--list-tools") {
      flags.listTools = true;
    } else if (k === "--only-tools") {
      pushTools("onlyTools", needVal(k, argv[++i]));
    } else if (k.startsWith("--only-tools=")) {
      pushTools("onlyTools", k.slice("--only-tools=".length));
    } else if (k === "--add-tools") {
      pushTools("addTools", needVal(k, argv[++i]));
    } else if (k.startsWith("--add-tools=")) {
      pushTools("addTools", k.slice("--add-tools=".length));
    } else if (k === "--remove-tools") {
      pushTools("removeTools", needVal(k, argv[++i]));
    } else if (k.startsWith("--remove-tools=")) {
      pushTools("removeTools", k.slice("--remove-tools=".length));
    } else if (k === "--append-system-prompt") {
      flags.appendSystemPrompt = needVal(k, argv[++i]);
    } else if (k.startsWith("--append-system-prompt=")) {
      flags.appendSystemPrompt = k.slice("--append-system-prompt=".length);
    } else if (k === "--append-system-prompt-file") {
      flags.appendSystemPromptFile = needVal(k, argv[++i]);
    } else if (k.startsWith("--append-system-prompt-file=")) {
      flags.appendSystemPromptFile = k.slice("--append-system-prompt-file=".length);
    } else if (k === "-f" || k === "--file") {
      flags.promptFile = needVal(k, argv[++i]);
    } else if (k.startsWith("--file=")) {
      flags.promptFile = k.slice("--file=".length);
    } else if (k === "--issue") {
      flags.issue = needVal(k, argv[++i]);
    } else if (k.startsWith("--issue=")) {
      flags.issue = k.slice("--issue=".length);
    } else if (k === "--worktree") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-") && /^[A-Za-z0-9._/-]+$/.test(next) && argv.length > i + 2) {
        flags.worktree = next;
        i++;
      } else {
        flags.worktree = true;
      }
    } else if (k.startsWith("--worktree=")) {
      const v = k.slice("--worktree=".length);
      flags.worktree = v ? v : true;
    } else if (k === "--disable-builtin-skills") {
      flags.disableBuiltinSkills = true;
    } else {
      rest.push(k);
    }
  }
  validateExecModeFlags(flags);
  return { flags, rest };
}

/** Read all text from an async iterable or string stdin source. */
async function readAllStdin(stdin?: AsyncIterable<Uint8Array | string> | string): Promise<string> {
  if (typeof stdin === "string") return stdin;
  const source: AsyncIterable<Uint8Array | string> = stdin ?? (Bun.stdin.stream() as AsyncIterable<Uint8Array>);
  const dec = new TextDecoder();
  let out = "";
  for await (const chunk of source) {
    out += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
  }
  out += dec.decode();
  return out;
}

/**
 * Resolve the prompt for non-stream exec invocations:
 * 1. Reads `-f/--file <path>` if provided.
 * 2. Combines with positional `args.prompt` if both are present, or returns positional `args.prompt`.
 * 3. When neither is given and `inputFormat` is not a stream format, reads piped stdin (when not a TTY).
 */
export async function resolvePrompt(
  args: Pick<ExecModeArgs, "cwd" | "prompt" | "promptFile" | "issue" | "settings" | "inputFormat" | "stdin" | "stdinIsTTY">,
): Promise<string | undefined> {
  let issueText: string | undefined;
  if (args.issue?.trim()) {
    const loaded = loadSettings({ cwd: args.cwd, runtimeSettingsPath: args.settings });
    const record = await fetchIssueByKey(args.issue.trim(), loaded.settings.issueTrackers);
    issueText = formatIssueContext(record);
  }

  let fileText: string | undefined;
  if (args.promptFile !== undefined) {
    const filePath = resolve(args.cwd, args.promptFile);
    if (!existsSync(filePath)) {
      throw new Error(`Prompt file not found: ${filePath}`);
    }
    fileText = readFileSync(filePath, "utf8");
    if (!fileText.trim()) {
      throw new Error(`Prompt file is empty: ${filePath}`);
    }
  }

  const positional = args.prompt?.trim() ? args.prompt : undefined;
  let body: string | undefined;
  if (fileText !== undefined && positional !== undefined) {
    body = `${fileText.trimEnd()}\n\n${positional}`;
  } else if (fileText !== undefined) {
    body = fileText.trimEnd();
  } else if (positional !== undefined) {
    body = positional;
  } else if (args.inputFormat !== "stream-json" && args.inputFormat !== "stream-jsonrpc") {
    const isTTY = args.stdin !== undefined ? false : (args.stdinIsTTY ?? Boolean(process.stdin.isTTY));
    if (!isTTY) {
      const text = (await readAllStdin(args.stdin)).trim();
      if (text) body = text;
    }
  }

  if (issueText && body) return `${issueText}\n\n${body}`;
  if (issueText) return issueText;
  return body;
}

/**
 * Build `rigwell.initialize_session` parameters from `ExecModeArgs`:
 * - Tool filters (`restrictToolIds`, `additionalToolIds`, `disabledToolIds`) with `MCP:<server>[/<tool>]` support
 * - System prompt append (`systemPrompt: { type: "preset", append }`) from `--append-system-prompt` / `--append-system-prompt-file`
 * - Worktree config (`worktree: { enabled: true, branch? }`) matching `src/worktree/connect.ts`
 * - `disableBuiltinSkills`, spec flags, and machine selection
 */
export function buildSessionInitParams(
  args: Pick<
    ExecModeArgs,
    | "cwd"
    | "machine"
    | "useSpec"
    | "specModel"
    | "specEffort"
    | "onlyTools"
    | "addTools"
    | "removeTools"
    | "appendSystemPrompt"
    | "appendSystemPromptFile"
    | "worktree"
    | "disableBuiltinSkills"
  >,
  knownToolNames?: string[],
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    machineId: "default",
    cwd: args.cwd,
  };

  if (args.machine) params.machine = args.machine;
  if (args.useSpec) params.interactionMode = "spec";
  if (args.specModel) params.specModeModelId = args.specModel;
  if (args.specEffort) params.specModeReasoningEffort = args.specEffort;

  if (args.onlyTools?.length) {
    params.restrictToolIds = expandToolSelectors(args.onlyTools, knownToolNames);
  }
  if (args.addTools?.length) {
    params.additionalToolIds = expandToolSelectors(args.addTools, knownToolNames);
  }
  if (args.removeTools?.length) {
    params.disabledToolIds = expandToolSelectors(args.removeTools, knownToolNames);
  }

  const appendParts: string[] = [];
  if (args.appendSystemPrompt !== undefined) {
    if (!args.appendSystemPrompt.trim()) throw new Error("--append-system-prompt must not be blank");
    appendParts.push(args.appendSystemPrompt);
  }
  if (args.appendSystemPromptFile !== undefined) {
    const filePath = resolve(args.cwd, args.appendSystemPromptFile);
    if (!existsSync(filePath)) {
      throw new Error(`System prompt file not found: ${filePath}`);
    }
    const content = readFileSync(filePath, "utf8");
    if (!content.trim()) {
      throw new Error(`System prompt file is empty: ${filePath}`);
    }
    appendParts.push(content.trimEnd());
  }
  if (appendParts.length > 0) {
    params.systemPrompt = { type: "preset", append: appendParts.join("\n\n") };
  }

  if (args.worktree === true) {
    params.worktree = { enabled: true };
  } else if (typeof args.worktree === "string" && args.worktree.trim()) {
    params.worktree = { enabled: true, branch: args.worktree.trim() };
  }

  if (args.disableBuiltinSkills) {
    params.disableBuiltinSkills = true;
  }

  return params;
}

export interface ListedTool {
  id: string;
  name: string;
  description: string;
  category: Tool["category"];
  source: "native" | "mcp";
  currentlyAllowed: boolean;
}

/** Resolve the session's tool list using `toolsForSession`, configured MCP tools, and CLI tool filters. */
export function resolveSessionTools(args: ExecModeArgs): ListedTool[] {
  const cwd = resolve(args.cwd);
  const userSettings = loadSettings({ cwd, runtimeSettingsPath: args.settings, trusted: false }).settings;
  const trusted = isFolderTrusted(cwd, userSettings.trustedFolders);
  const settings = loadSettings({ cwd, runtimeSettingsPath: args.settings, trusted }).settings;

  const fileEditProfile: FileEditProfile | undefined =
    settings.fileEditToolProfile === "apply-patch" || settings.fileEditToolProfile === "create-edit"
      ? settings.fileEditToolProfile
      : undefined;

  const extraIds = args.addTools?.length ? expandToolSelectors(args.addTools) : undefined;
  const coreTools = toolsForSession({
    autonomy: args.auto ?? "off",
    skipPermissions: args.skip === true,
    specMode: args.useSpec === true,
    fileEditProfile,
    extraIds,
  });

  const entries: ListedTool[] = coreTools.map((t) => ({
    id: t.name,
    name: t.name,
    description: t.description,
    category: t.category,
    source: "native" as const,
    currentlyAllowed: true,
  }));

  const seen = new Set(entries.map((e) => e.id));

  // Include explicit/injected MCP tools if provided (e.g. from connected MCP clients or tests).
  if (args.mcpTools?.length) {
    for (const mt of args.mcpTools) {
      const id = mt.llmName ?? mcpLlmName(mt.server, mt.tool);
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({
        id,
        name: id,
        description: mt.description ?? `${mt.tool} (MCP server ${mt.server})`,
        category: "other",
        source: "mcp",
        currentlyAllowed: true,
      });
    }
  }

  // Also include configured MCP servers (as server-level entries if no individual tools were already listed for them).
  const mcpCfg = loadMcpConfig({ cwd, trustProject: trusted });
  for (const srv of mcpCfg.servers) {
    if (srv.disabled) continue;
    const prefix = `${srv.name.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
    const hasSpecific = entries.some((e) => e.source === "mcp" && e.id.startsWith(prefix));
    if (!hasSpecific) {
      const id = `${prefix}*`;
      if (!seen.has(id)) {
        seen.add(id);
        entries.push({
          id,
          name: id,
          description: `MCP server ${srv.name} (${srv.type})`,
          category: "other",
          source: "mcp",
          currentlyAllowed: true,
        });
      }
    }
  }

  // Apply --only-tools (hard allowlist) and --remove-tools (denylist).
  let filtered = entries;
  if (args.onlyTools?.length) {
    filtered = filtered.filter((e) => args.onlyTools!.some((sel) => matchesToolSelector(e.id, sel)));
  }
  if (args.removeTools?.length) {
    filtered = filtered.filter((e) => !args.removeTools!.some((sel) => matchesToolSelector(e.id, sel)));
  }

  return filtered;
}

/**
 * `--list-tools`: resolves the session's tool list and prints JSON (when `--output-format json`)
 * or a human-readable list to stdout. Returns exit code 0.
 */
export async function runListTools(args: ExecModeArgs): Promise<number> {
  const write = args.stdout ?? ((s: string) => process.stdout.write(s));
  const tools = resolveSessionTools(args);
  if (args.outputFormat === "json") {
    write(JSON.stringify({ tools }, null, 2) + "\n");
  } else {
    if (!tools.length) {
      write("No tools available.\n");
    } else {
      for (const t of tools) {
        const firstLine = t.description.split(/\r?\n/)[0] ?? "";
        write(`${t.name}  [${t.category}, ${t.source}]  ${firstLine}\n`);
      }
    }
  }
  return 0;
}

export interface ExecJsonToolCall {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
  isError?: boolean;
  content?: unknown;
}

export interface ExecJsonResult {
  type: "result";
  sessionId: string;
  text: string;
  reason: string;
  isError: boolean;
  toolCalls: ExecJsonToolCall[];
  usage: TokenUsage | null;
  durationMs: number;
}

/** Internal helper to drive an in-process connection via JSON-RPC requests. */
function createInProcessDriver(
  args: ExecModeArgs,
  onNotification: (n: Record<string, unknown>) => void,
) {
  let reqN = 0;
  const waiters = new Map<string, (m: any) => void>();
  const log = args.log ?? ((m: string) => process.stderr.write(m + "\n"));
  const opts: ConnectionOptions = {
    canPrompt: false,
    runtimeSettingsPath: args.settings,
    retryBaseDelayMs: args.retryBaseDelayMs,
    log,
    forced: {
      autonomyLevel: args.auto ?? "off",
      skipPermissions: args.skip || undefined,
      modelId: args.model,
      machine: args.machine,
    },
  };
  const conn = createConnection((line) => {
    for (const raw of line.split("\n")) {
      if (!raw.trim()) continue;
      const m = JSON.parse(raw);
      if (m.type === "response") {
        const w = waiters.get(m.id);
        if (w) {
          waiters.delete(m.id);
          w(m);
        }
        continue;
      }
      const n = m.params?.notification;
      if (n) onNotification(n);
    }
  }, opts);

  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<any>((res) => {
      const id = `cli-${++reqN}`;
      waiters.set(id, res);
      conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "request", id, method: `rigwell.${method}`, params }) + "\n");
    });

  return { conn, call };
}

/** Resolve the session id to load when resuming/continuing, or undefined to initialize a new session. */
function resolveLoadSessionId(args: ExecModeArgs): string | undefined {
  if (typeof args.resume === "string") return args.resume;
  return args.sessionId;
}

/**
 * `--output-format json`: runs a one-shot prompt and emits a single JSON object
 * `{ type: "result", sessionId, text, reason, isError, toolCalls, usage, durationMs }` to stdout.
 */
export async function runExecJson(args: ExecModeArgs): Promise<number> {
  const write = args.stdout ?? ((s: string) => process.stdout.write(s));
  const prompt = await resolvePrompt(args);
  if (!prompt) {
    throw new Error("No prompt provided (pass a prompt argument, -f/--file <path>, or pipe stdin)");
  }

  const startedAt = Date.now();
  let text = "";
  let lastMessageId = "";
  let lastReason = "";
  let lastUsage: TokenUsage | null = null;
  const toolMap = new Map<string, ExecJsonToolCall>();
  const toolOrder: string[] = [];

  let turnDone!: (reason: string) => void;
  const finished = new Promise<string>((r) => {
    turnDone = r;
  });

  const { conn, call } = createInProcessDriver(args, (n) => {
    if (n.type === "assistant_text_delta") {
      if (lastMessageId && n.messageId !== lastMessageId && text && !text.endsWith("\n")) {
        text += "\n";
      }
      lastMessageId = String(n.messageId ?? "");
      text += String(n.textDelta ?? "");
    } else if (n.type === "tool_call" && n.toolUse && typeof n.toolUse === "object") {
      const tu = n.toolUse as { id?: string; name?: string; input?: Record<string, unknown> };
      if (tu.id) {
        const existing = toolMap.get(tu.id);
        if (!existing) {
          toolOrder.push(tu.id);
          toolMap.set(tu.id, {
            toolUseId: tu.id,
            name: String(tu.name ?? ""),
            input: (tu.input && typeof tu.input === "object" ? tu.input : {}) as Record<string, unknown>,
          });
        } else {
          if (tu.name) existing.name = tu.name;
          if (tu.input && typeof tu.input === "object" && Object.keys(tu.input).length > 0) {
            existing.input = tu.input;
          }
        }
      }
    } else if (n.type === "tool_result" && typeof n.toolUseId === "string") {
      const existing = toolMap.get(n.toolUseId);
      if (existing) {
        existing.isError = Boolean(n.isError);
        existing.content = n.content;
      } else {
        toolOrder.push(n.toolUseId);
        toolMap.set(n.toolUseId, {
          toolUseId: n.toolUseId,
          name: "",
          input: {},
          isError: Boolean(n.isError),
          content: n.content,
        });
      }
    } else if (n.type === "agent_turn_completed") {
      lastReason = String(n.reason ?? "completed");
      if (n.cumulativeTokenUsage && typeof n.cumulativeTokenUsage === "object") {
        lastUsage = n.cumulativeTokenUsage as TokenUsage;
      } else if (n.tokenUsage && typeof n.tokenUsage === "object") {
        lastUsage = n.tokenUsage as TokenUsage;
      }
      turnDone(lastReason);
    }
  });

  try {
    const loadId = resolveLoadSessionId(args);
    const initParams = buildSessionInitParams(args);
    const init = loadId
      ? await call("load_session", { ...initParams, sessionId: loadId })
      : await call("initialize_session", initParams);
    if (init.error) {
      const out: ExecJsonResult = {
        type: "result",
        sessionId: loadId ?? "",
        text: "",
        reason: "error",
        isError: true,
        toolCalls: [],
        usage: null,
        durationMs: Date.now() - startedAt,
      };
      write(JSON.stringify({ ...out, error: init.error.message }) + "\n");
      return 1;
    }

    const sessionId = String(init.result.sessionId);
    const added = await call("add_user_message", { text: prompt });
    if (added.error) {
      const out: ExecJsonResult = {
        type: "result",
        sessionId,
        text: "",
        reason: "error",
        isError: true,
        toolCalls: [],
        usage: null,
        durationMs: Date.now() - startedAt,
      };
      write(JSON.stringify({ ...out, error: added.error.message }) + "\n");
      return 1;
    }

    let reason = await finished;
    const settled = await call("settle_session", {});
    if (settled.error) reason = "error";
    else reason = lastReason || reason;

    await call("close_session", { reason: "other" });
    const isError = reason !== "completed";
    const result: ExecJsonResult = {
      type: "result",
      sessionId,
      text,
      reason,
      isError,
      toolCalls: toolOrder.map((id) => toolMap.get(id)!),
      usage: lastUsage,
      durationMs: Date.now() - startedAt,
    };
    write(JSON.stringify(result) + "\n");
    return isError ? 1 : 0;
  } finally {
    await conn.shutdown();
  }
}

/** Extract a user prompt string from an incoming stream-json NDJSON message. */
function extractStreamUserText(msg: Record<string, unknown>): string | undefined {
  if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
  if (typeof msg.prompt === "string" && msg.prompt.trim()) return msg.prompt;
  if (typeof msg.content === "string" && msg.content.trim()) return msg.content;
  if (Array.isArray(msg.content)) {
    const joined = msg.content
      .filter((b): b is { type: string; text: string } => Boolean(b && typeof b === "object" && (b as any).type === "text" && typeof (b as any).text === "string"))
      .map((b) => b.text)
      .join("\n");
    if (joined.trim()) return joined;
  }
  if (msg.message && typeof msg.message === "object") {
    return extractStreamUserText(msg.message as Record<string, unknown>);
  }
  return undefined;
}

/** Iterate newline-delimited lines from a string or async iterable stdin stream. */
async function* readLines(stdin?: AsyncIterable<Uint8Array | string> | string): AsyncGenerator<string> {
  if (typeof stdin === "string") {
    for (const line of stdin.split(/\r?\n/)) yield line;
    return;
  }
  const source: AsyncIterable<Uint8Array | string> = stdin ?? (Bun.stdin.stream() as AsyncIterable<Uint8Array>);
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of source) {
    buf += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      yield line;
    }
  }
  buf += dec.decode();
  if (buf) yield buf.endsWith("\r") ? buf.slice(0, -1) : buf;
}

/**
 * `--output-format stream-json` (and optional `--input-format stream-json` for multi-turn NDJSON):
 * Emits NDJSON events:
 * - `{ type: "system", subtype: "init", sessionId, modelId, autonomyLevel }`
 * - `{ type: "assistant", messageId, textDelta }`
 * - `{ type: "tool_call", toolUseId, name, input }`
 * - `{ type: "tool_result", toolUseId, isError, content }`
 * - `{ type: "result", sessionId, text, reason, isError, durationMs }`
 */
export async function runExecStreamJson(args: ExecModeArgs): Promise<number> {
  const write = args.stdout ?? ((s: string) => process.stdout.write(s));
  const emit = (ev: Record<string, unknown>) => write(JSON.stringify(ev) + "\n");

  const multiTurn = args.inputFormat === "stream-json";
  const initialPrompt = multiTurn ? undefined : await resolvePrompt(args);
  if (!multiTurn && !initialPrompt) {
    throw new Error("No prompt provided (pass a prompt argument, -f/--file <path>, or pipe stdin)");
  }

  let turnText = "";
  let lastMessageId = "";
  let lastReason = "";
  let turnStartedAt = Date.now();
  let pendingTurnDone: ((reason: string) => void) | undefined;
  const pendingToolCalls = new Map<string, { name: string; input: Record<string, unknown>; emittedWithInput: boolean; emittedAny: boolean }>();

  const { conn, call } = createInProcessDriver(args, (n) => {
    if (n.type === "assistant_text_delta") {
      const messageId = String(n.messageId ?? "");
      const textDelta = String(n.textDelta ?? "");
      if (lastMessageId && messageId !== lastMessageId && turnText && !turnText.endsWith("\n")) {
        turnText += "\n";
      }
      lastMessageId = messageId;
      turnText += textDelta;
      emit({ type: "assistant", messageId, textDelta });
    } else if (n.type === "tool_call" && n.toolUse && typeof n.toolUse === "object") {
      const tu = n.toolUse as { id?: string; name?: string; input?: Record<string, unknown> };
      if (!tu.id) return;
      const input = (tu.input && typeof tu.input === "object" ? tu.input : {}) as Record<string, unknown>;
      const hasInput = Object.keys(input).length > 0;
      const prev = pendingToolCalls.get(tu.id);
      if (!prev) {
        pendingToolCalls.set(tu.id, { name: String(tu.name ?? ""), input, emittedWithInput: false, emittedAny: false });
      } else {
        if (tu.name) prev.name = tu.name;
        if (hasInput) prev.input = input;
      }
      const cur = pendingToolCalls.get(tu.id)!;
      if (hasInput && !cur.emittedWithInput) {
        cur.emittedWithInput = true;
        cur.emittedAny = true;
        emit({ type: "tool_call", toolUseId: tu.id, name: cur.name, input: cur.input });
      }
    } else if (n.type === "tool_result" && typeof n.toolUseId === "string") {
      const cur = pendingToolCalls.get(n.toolUseId);
      if (cur && !cur.emittedAny) {
        cur.emittedAny = true;
        emit({ type: "tool_call", toolUseId: n.toolUseId, name: cur.name, input: cur.input });
      }
      emit({
        type: "tool_result",
        toolUseId: n.toolUseId,
        isError: Boolean(n.isError),
        content: n.content,
      });
    } else if (n.type === "error") {
      emit({ type: "error", message: String(n.message ?? "Unknown error") });
    } else if (n.type === "agent_turn_completed") {
      lastReason = String(n.reason ?? "completed");
      const done = pendingTurnDone;
      pendingTurnDone = undefined;
      done?.(lastReason);
    }
  });

  try {
    const loadId = resolveLoadSessionId(args);
    const initParams = buildSessionInitParams(args);
    const init = loadId
      ? await call("load_session", { ...initParams, sessionId: loadId })
      : await call("initialize_session", initParams);
    if (init.error) {
      emit({ type: "error", message: init.error.message });
      return 1;
    }

    const sessionId = String(init.result.sessionId);
    const modelId = String(init.result.settings?.modelId ?? "");
    const autonomyLevel = String(init.result.settings?.autonomyLevel ?? "off");
    emit({ type: "system", subtype: "init", sessionId, modelId, autonomyLevel });

    const runTurn = async (prompt: string): Promise<boolean> => {
      turnText = "";
      lastMessageId = "";
      lastReason = "";
      turnStartedAt = Date.now();
      pendingToolCalls.clear();
      const finished = new Promise<string>((resolveTurn) => {
        pendingTurnDone = resolveTurn;
      });
      const added = await call("add_user_message", { text: prompt });
      if (added.error) {
        pendingTurnDone = undefined;
        emit({
          type: "result",
          sessionId,
          text: "",
          reason: "error",
          isError: true,
          durationMs: Date.now() - turnStartedAt,
          error: added.error.message,
        });
        return false;
      }
      let reason = await finished;
      const settled = await call("settle_session", {});
      if (settled.error) reason = "error";
      else reason = lastReason || reason;
      const isError = reason !== "completed";
      emit({
        type: "result",
        sessionId,
        text: turnText,
        reason,
        isError,
        durationMs: Date.now() - turnStartedAt,
      });
      return !isError;
    };

    let allOk = true;
    if (multiTurn) {
      for await (const rawLine of readLines(args.stdin)) {
        const line = rawLine.trim();
        if (!line) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line);
        } catch {
          emit({ type: "error", message: `Invalid JSON line: ${line.slice(0, 120)}` });
          allOk = false;
          continue;
        }
        if (msg.type === "cancel" || msg.type === "interrupt") {
          await call("interrupt_session", { discardQueuedMessages: true });
          continue;
        }
        const text = extractStreamUserText(msg);
        if (!text) {
          emit({ type: "error", message: "Input NDJSON message must contain text or prompt" });
          allOk = false;
          continue;
        }
        const ok = await runTurn(text);
        if (!ok) allOk = false;
      }
    } else {
      allOk = await runTurn(initialPrompt!);
    }

    await call("close_session", { reason: "other" });
    return allOk ? 0 : 1;
  } finally {
    await conn.shutdown();
  }
}
