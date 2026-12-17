#!/usr/bin/env bun
// rigwell CLI: `exec` (stdio JSON-RPC or a one-shot prompt) and `daemon` (many sessions over a Unix socket).
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { rigwellHome } from "../storage/paths.ts";
import type { ConnectionOptions } from "../daemon/connection.ts";
import type { AutonomyLevel } from "../core/types.ts";
import { activeProfile, applyProfileOption, createLocalProfile, listLocalProfiles, profileRoot, updateLocalProfile } from "../storage/local-profiles.ts";
import {
  buildSessionInitParams,
  resolvePrompt,
  runExecJson,
  runExecStreamJson,
  runListTools,
  splitToolList,
  validateExecModeFlags,
  type ExecInputFormat,
  type ExecModeArgs,
  type ExecOutputFormat,
} from "./exec-modes.ts";

// A supervisor, shell pipe or terminal can close stdout or stderr while a command is still logging.
// Treat EPIPE as the reader leaving, not as a crash.
for (const stream of [process.stdout, process.stderr]) stream.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "EPIPE") throw error; });

const log = (m: string) => process.stderr.write(m + "\n");

const USAGE = `Usage:
  rigwell exec --input-format stream-jsonrpc --output-format stream-jsonrpc [options]
  rigwell exec --output-format <text|json|stream-json|acp> [options] ["<prompt>"]
  rigwell exec [options] "<prompt>"
  rigwell acp [options]            start Agent Client Protocol (ACP) stdio server
  rigwell acp-registry list|install|remove <id> [options]  manage SHA-256 verified ACP agents
  rigwell prd-check "<request>" [--prd <path>] [--model <id>] [--inbox] [--json]  evaluate request against PRD.md
  rigwell doctor [--json] [--verbose] [--timeout <ms>] [--checks <list|all>]
  rigwell mcp list|add|remove|auth|permissions [options]
  rigwell loop create|list|pause|resume|cancel [options]
  rigwell sessions search <query> [--semantic] [--limit <n>] [--cwd <dir>] [--json]
  rigwell daemon [--socket <path>] [--ws-port <n>] [--settings <path>] [--no-ws] [--no-automations]
  rigwell daemon --stdio [--socket <path>]   bridge to an already running daemon
  rigwell [tui] [options]        interactive terminal UI (default when no subcommand is given)
  rigwell eval <run|report|tasks> [options]   (see rigwell eval --help)
  rigwell export <session-id> <file.html|file.md>
  rigwell import <file|url> [--fork --cwd <folder>]
  rigwell sync status|configure <file.json>|off|now|view <kind/id>|restore <kind/id> [--cwd <folder>]
  rigwell memory list|search|read|write|edit|delete|trash|restore|audit|repair|export|import|scopes [options]
  rigwell machine add <name> <user@host> | bootstrap <name>
  rigwell machine list | update <name> | restart <name> | stop <name> | remove <name> | update-all
  rigwell plugin list|install|update|disable|enable|uninstall|index-add|index-remove|install-index
  rigwell wiki build|update|list|search|read|video [--cwd <folder>]
  rigwell learn [list|<lesson>|practice <lesson>|check <id>]
  rigwell readiness-report [--cwd <folder>] [--build "command"] [--test "command"] [--tool executable] [--run]
  rigwell profile list|create <id> [name]|edit <id> <name> [role]
  rigwell --profile <id> <command>   use separate settings, credentials and sessions

Sign in with an account plan (OAuth, see docs/auth.md): rigwell auth login <name> [--device] | logout <name> | status
Credentials: rigwell credential set <name> (value on stdin) | delete <name>; use apiKey "keychain:<name>" in customModels.

Options for exec:
  -o, --output-format <fmt>    output format: text|json|stream-json|stream-jsonrpc|acp (default: text)
  --input-format <fmt>         input format: stream-json|stream-jsonrpc
  -f, --file <path>            read prompt from file
  --issue <KEY>                prepend Linear/Jira issue context (e.g. ENG-123 or jira:PROJ-42)
  --auto <low|medium|high>     autonomy level (default: off, read-only)
  --skip-permissions-unsafe    run every tool call without asking (not with --auto)
  -m, --model <id>             model id, e.g. custom:My-Model-0
  --cwd <dir>                  working directory (default: current directory)
  -w, --worktree [name]        run in a git worktree (optional branch name)
  --machine <name>             run on a saved, bootstrapped SSH machine
  -s, --session-id <id>        continue an existing session (prompt mode)
  -r, --resume [id]            resume a session; without an id, print a numbered list of sessions and exit
                               (an id is a session id of 8 or more characters; a prompt is never taken for one)
  --fork <id>                  copy a session into a new one and continue the copy
  --use-spec                   start in spec mode (read-only planning)
  --spec-model <id>            model for spec mode (implies --use-spec's model choice; the session model otherwise)
  --spec-reasoning-effort <e>  reasoning effort for spec mode
  --list-tools                 list available tools and exit
  --only-tools <ids>           restrict to tool IDs or MCP:<server>[/<tool>] selectors (comma-separated)
  --add-tools <ids>            add tool IDs or MCP:<server>[/<tool>] selectors (comma-separated)
  --remove-tools <ids>         remove tool IDs or MCP:<server>[/<tool>] selectors (comma-separated)
  --append-system-prompt <t>   append custom text to the system prompt
  --append-system-prompt-file <path>  append file contents to the system prompt
  --disable-builtin-skills     disable built-in skills for this session
  --trust                      trust the working folder: its project settings, hooks, AGENTS.md, skills and agents load
                               (same as RIGWELL_TRUST_CWD=1; folders listed in trustedFolders are always trusted)
  --settings <path>            extra settings file for this process (runtime level)

Options for tui (also --auto, -m/--model, --cwd, --skip-permissions-unsafe, --settings, -r/--resume, --fork, --use-spec, --spec-*, --trust):
  --daemon                     use the running daemon's Unix socket instead of an in-process session
  --socket <path>              daemon socket path (implies --daemon)
  --url <ws://...> --token <t> connect to the daemon over WebSocket (token defaults to daemon.json)`;

interface ExecArgs extends ExecModeArgs {
  skip: boolean;
  cwd: string;
  useSpec: boolean;
}

function fail(msg: string): never { log(`rigwell: ${msg}`); process.exit(2); }

function parseExec(argv: string[]): ExecArgs {
  const a: ExecArgs = { skip: false, cwd: process.cwd(), useSpec: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => argv[++i] ?? fail(`${k} needs a value`);
    switch (k) {
      case "--input-format": a.inputFormat = val() as ExecInputFormat; break;
      case "-o": case "--output-format": a.outputFormat = val() as ExecOutputFormat; break;
      case "-f": case "--file": a.promptFile = resolve(val()); break;
      case "--issue": a.issue = val(); break;
      case "--list-tools": a.listTools = true; break;
      case "--only-tools": a.onlyTools = [...(a.onlyTools ?? []), ...splitToolList(val())]; break;
      case "--add-tools": a.addTools = [...(a.addTools ?? []), ...splitToolList(val())]; break;
      case "--remove-tools": a.removeTools = [...(a.removeTools ?? []), ...splitToolList(val())]; break;
      case "--append-system-prompt": a.appendSystemPrompt = val(); break;
      case "--append-system-prompt-file": a.appendSystemPromptFile = resolve(val()); break;
      case "--disable-builtin-skills": a.disableBuiltinSkills = true; break;
      case "-w": case "--worktree": {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-") && /^[A-Za-z0-9._/-]+$/.test(next)) { a.worktree = next; i++; }
        else a.worktree = true;
        break;
      }
      case "--auto": {
        const v = val();
        if (!["low", "medium", "high"].includes(v)) fail(`--auto must be low, medium or high`);
        a.auto = v as AutonomyLevel; break;
      }
      case "--skip-permissions-unsafe": a.skip = true; break;
      case "-m": case "--model": a.model = val(); break;
      case "--cwd": a.cwd = val(); break;
      case "--machine": a.machine = val(); break;
      case "-s": case "--session-id": a.sessionId = val(); break;
      case "-r": case "--resume": {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-") && /^[A-Za-z0-9_-]{8,}$/.test(next)) { a.resume = next; i++; } else a.resume = true;
        break;
      }
      case "--fork": a.fork = val(); break;
      case "--use-spec": a.useSpec = true; break;
      case "--spec-model": a.specModel = val(); a.useSpec = true; break;
      case "--spec-reasoning-effort": a.specEffort = val(); a.useSpec = true; break;
      case "--trust": process.env.RIGWELL_TRUST_CWD = "1"; break;
      case "--settings": a.settings = resolve(val()); break;
      case "-h": case "--help": log(USAGE); process.exit(0);
      default:
        if (k.startsWith("-")) fail(`unknown option ${k}\n${USAGE}`);
        rest.push(k);
    }
  }
  if (a.auto && a.skip) fail("--auto and --skip-permissions-unsafe cannot be used together");
  try { validateExecModeFlags(a); } catch (e) { fail((e as Error).message); }
  if (a.machine && !["local", "default"].includes(a.machine)) { if (!argv.includes("--cwd")) a.cwd = "."; }
  else a.cwd = resolve(a.cwd);
  if (rest.length) a.prompt = rest.join(" ");
  return a;
}

/** `-r` without an id: a numbered list of sessions (newest first, pinned first), from list_sessions. */
async function printSessionList(cwd: string, machine?: string) {
  const { routedSessionList } = await import("../machines/resume.ts");
  const rows = await routedSessionList(cwd, machine);
  if (!rows.length) { process.stdout.write("No sessions to resume in this folder.\n"); return; }
  rows.forEach((r, i) => {
    const when = r.updatedAt.replace("T", " ").slice(0, 16);
    process.stdout.write(`${String(i + 1).padStart(3)}. ${r.pinned ? "* " : ""}${r.title}  [${r.sessionId}]  ${when}\n`);
  });
  process.stdout.write("Resume one with: rigwell -r <session id>\n");
}

/** Resolves --resume / --fork / -s to the session id to load, or exits after printing the list. */
async function sessionToLoad(a: ExecArgs): Promise<string | undefined> {
  if (a.resume === true) { await printSessionList(a.cwd, a.machine); process.exit(0); }
  const id = (typeof a.resume === "string" ? a.resume : undefined) ?? a.sessionId;
  if (a.fork) {
    const { forkRoutedSession } = await import("../machines/resume.ts");
    const id = await forkRoutedSession(a.fork, a.cwd, a.machine);
    log(`[fork] ${a.fork} -> ${id}`);
    return id;
  }
  return id;
}

/** initialize_session params for the spec flags. */
function specParams(a: ExecArgs): Record<string, unknown> {
  return {
    ...(a.machine ? { machine: a.machine } : {}),
    ...(a.useSpec ? { interactionMode: "spec" } : {}), ...(a.specModel ? { specModeModelId: a.specModel } : {}),
    ...(a.specEffort ? { specModeReasoningEffort: a.specEffort } : {}),
  };
}

async function readStdin(onChunk: (s: string) => void) {
  const dec = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) onChunk(dec.decode(chunk as Uint8Array, { stream: true }));
}

function cleanupOnSignal(shutdown: () => Promise<void>) {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void shutdown().then(() => process.exit(130), (e) => { log(`rigwell: shutdown failed: ${(e as Error).message}`); process.exit(1); });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function execJsonRpc(a: ExecArgs) {
  if (a.inputFormat !== "stream-jsonrpc" || a.outputFormat !== "stream-jsonrpc") {
    fail("use both --input-format stream-jsonrpc and --output-format stream-jsonrpc, or pass a prompt");
  }
  const { createConnection } = await import("../daemon/connection.ts");
  const conn = createConnection((line) => process.stdout.write(line), {
    canPrompt: true, runtimeSettingsPath: a.settings, log,
    forced: { autonomyLevel: a.auto, skipPermissions: a.skip || undefined, modelId: a.model, machine: a.machine },
  });
  cleanupOnSignal(() => conn.shutdown());
  await readStdin((s) => conn.peer.feed(s));
  await conn.shutdown();
  process.exit(0);
}

/** One-shot prompt: drives a connection in-process and prints the assistant's text. Never prompts (spec §5.5.6). */
async function execPrompt(a: ExecArgs) {
  const { createConnection } = await import("../daemon/connection.ts");
  let reqN = 0;
  const waiters = new Map<string, (m: any) => void>();
  let turnDone: (reason: string) => void;
  const finished = new Promise<string>((r) => (turnDone = r));
  let lastMessageId = "";
  let lastReason = "";
  const opts: ConnectionOptions = {
    canPrompt: false, runtimeSettingsPath: a.settings, log,
    forced: { autonomyLevel: a.auto ?? "off", skipPermissions: a.skip || undefined, modelId: a.model, machine: a.machine },
  };
  const conn = createConnection((line) => {
    const m = JSON.parse(line);
    if (m.type === "response") return waiters.get(m.id)?.(m);
    const n = m.params?.notification;
    if (!n) return;
    if (n.type === "assistant_text_delta") {
      if (lastMessageId && n.messageId !== lastMessageId) process.stdout.write("\n");
      lastMessageId = n.messageId;
      process.stdout.write(n.textDelta);
    } else if (n.type === "tool_call" && n.toolUse?.input && Object.keys(n.toolUse.input).length) {
      // shown once per call when complete input arrives in the final message
    } else if (n.type === "tool_result") {
      log(`[tool] ${n.isError ? "error" : "ok"} ${n.toolUseId}`);
    } else if (n.type === "error") {
      log(`rigwell: ${n.message}`);
    } else if (n.type === "agent_turn_completed") {
      lastReason = n.reason;
      turnDone(n.reason);
    }
  }, opts);
  cleanupOnSignal(() => conn.shutdown());
  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<any>((res) => {
      const id = `cli-${++reqN}`;
      waiters.set(id, res);
      conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "request", id, method: `rigwell.${method}`, params }) + "\n");
    });
  const promptText = await resolvePrompt(a);
  if (!promptText) fail("exec needs a prompt (argument, -f/--file, or stdin)");
  const loadId = await sessionToLoad(a);
  const init = loadId
    ? await call("load_session", { sessionId: loadId, cwd: a.cwd, ...(a.machine ? { machine: a.machine } : {}) })
    : await call("initialize_session", { machineId: "default", cwd: a.cwd, ...buildSessionInitParams(a) });
  if (init.error) { await conn.shutdown(); fail(init.error.message); }
  log(`[session] ${init.result.sessionId} model=${init.result.settings.modelId} autonomy=${init.result.settings.autonomyLevel}`);
  const added = await call("add_user_message", { text: promptText });
  if (added.error) { await conn.shutdown(); fail(added.error.message); }
  let reason = await finished;
  // Background jobs may still be running; wait for them and for the wake turns they cause.
  const settled = await call("settle_session", {});
  if (settled.error) { await conn.shutdown(); fail(settled.error.message); }
  reason = lastReason || reason;
  process.stdout.write("\n");
  await call("close_session", { reason: "other" });
  log(`[turn] ${reason}`);
  await conn.shutdown();
  process.exit(reason === "completed" ? 0 : 1);
}

/** `rigwell` / `rigwell tui`: the interactive UI, on an in-process session or a daemon connection. */
async function tui(argv: string[]) {
  const TUI_ONLY_VALUE = ["--socket", "--url", "--token"];
  const TUI_ONLY_FLAG = ["--daemon"];
  const execArgv: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (TUI_ONLY_VALUE.includes(argv[i])) i++;
    else if (!TUI_ONLY_FLAG.includes(argv[i])) execArgv.push(argv[i]);
  }
  const a = parseExec(execArgv);
  const val = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] ?? fail(`${k} needs a value`) : undefined; };
  const { runTui } = await import("../tui/app.ts");
  const { SocketTransport, WebSocketTransport } = await import("../sdk/transport.ts");
  const { readDaemonInfo } = await import("../sdk/session.ts");
  const { defaultSocketPath } = await import("../daemon/daemon.ts");
  const url = val("--url");
  const socket = val("--socket");
  const makeTransport = async () => {
    if (url) return WebSocketTransport.connect(url, val("--token") ?? readDaemonInfo()?.token);
    if (socket || argv.includes("--daemon")) return SocketTransport.connect(socket ? resolve(socket) : defaultSocketPath());
    const { inProcessTransport } = await import("../sdk/in-process.ts");
    return inProcessTransport({ canPrompt: true, runtimeSettingsPath: a.settings, log });
  };
  const sessionParams: Record<string, unknown> = buildSessionInitParams(a);
  if (a.settings) sessionParams.runtimeSettingsPath = a.settings;
  if (a.model) sessionParams.modelId = a.model;
  if (a.auto) sessionParams.autonomyLevel = a.auto;
  if (a.skip) sessionParams.skipPermissionsUnsafe = true;
  const resumeSessionId = await sessionToLoad(a);
  const connection = url ? `WebSocket ${url}` : socket || argv.includes("--daemon") ? `daemon socket ${socket ? resolve(socket) : defaultSocketPath()}` : "in-process";
  const code = await runTui({ cwd: a.cwd, makeTransport, sessionParams, resumeSessionId, homeDir: rigwellHome(), log, connection, settingsPath: a.settings });
  process.exit(code);
}

let daemonCommandActive = false;
async function main() {
  const [cmd, ...argv] = applyProfileOption(process.argv.slice(2));
  if (cmd === "profile") {
    const [action, id, name, role] = argv, root = profileRoot();
    if (action === "list") process.stdout.write(JSON.stringify({ active: activeProfile(), profiles: listLocalProfiles(root) }) + "\n");
    else if (action === "create" && id) process.stdout.write(JSON.stringify(createLocalProfile(root, id, name)) + "\n");
    else if (action === "edit" && id && name) process.stdout.write(JSON.stringify(updateLocalProfile(root, id, name, role ?? "")) + "\n");
    else fail("usage: rigwell profile list|create <id> [name]|edit <id> <name> [role]");
    return;
  }
  if (cmd === "exec") {
    const a = parseExec(argv);
    if (a.listTools) process.exit(await runListTools({ ...a, log }));
    if (a.resume === true && a.prompt === undefined && !a.promptFile && !a.inputFormat && a.outputFormat !== "acp") {
      await printSessionList(a.cwd, a.machine);
      process.exit(0);
    }
    if (a.outputFormat === "acp") {
      const { runAcpStdio } = await import("./acp.ts");
      process.exit(await runAcpStdio({ ...a, log }));
    }
    if (a.inputFormat === "stream-jsonrpc" || a.outputFormat === "stream-jsonrpc") return execJsonRpc(a);
    if (a.outputFormat === "stream-json" || a.inputFormat === "stream-json") {
      process.exit(await runExecStreamJson({ ...a, log }));
    }
    if (a.outputFormat === "json") {
      process.exit(await runExecJson({ ...a, log }));
    }
    if (a.prompt !== undefined || a.promptFile !== undefined || a.issue !== undefined || !process.stdin.isTTY) return execPrompt(a);
    return execJsonRpc(a);
  }
  if (cmd === "acp") {
    const a = parseExec(["--output-format", "acp", ...argv]);
    const { runAcpStdio } = await import("./acp.ts");
    process.exit(await runAcpStdio({ ...a, log }));
  }
  if (cmd === "acp-registry") process.exit(await (await import("./acp-registry.ts")).acpRegistryMain(argv));
  if (cmd === "prd-check") process.exit(await (await import("./prd-check.ts")).prdCheckMain(argv));
  if (cmd === "doctor") process.exit(await (await import("./doctor.ts")).doctorMain(argv));
  if (cmd === "mcp") process.exit(await (await import("./mcp.ts")).mcpMain(argv));
  if (cmd === "loop") process.exit(await (await import("./loop.ts")).loopMain(argv));
  if (cmd === "credential") {
    // rigwell credential set <name> (the value is read from stdin) | delete <name>. Settings use apiKey: "keychain:<name>".
    const { storeCredential, removeCredential } = await import("../storage/credentials.ts");
    const [action, name] = argv;
    if (!name || (action !== "set" && action !== "delete")) fail("usage: rigwell credential <set|delete> <name>  (set reads the value from stdin)");
    if (action === "delete") { log(removeCredential(name) ? `deleted ${name}` : `no credential named ${name}`); process.exit(0); }
    const value = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    if (!value) fail("no value on stdin");
    log(`stored ${name} in ${storeCredential(name, value)}`);
    process.exit(0);
  }
  if (cmd === "auth") process.exit(await (await import("../auth/cli.ts")).authMain(argv));
  if (cmd === "machine") return (await import("../machines/cli.ts")).machineMain(argv);
  if (cmd === "plugin") return (await import("../plugins/cli.ts")).pluginMain(argv);
  if (cmd === "wiki") return (await import("../wiki/cli.ts")).wikiMain(argv);
  if (cmd === "learn") return (await import("../academy/cli.ts")).learnMain(argv);
  if (cmd === "readiness-report") return (await import("../missions/readiness-cli.ts")).readinessMain(argv);
  if (cmd === "sessions") {
    const [sub, ...rest] = argv;
    if (sub !== "search") fail("usage: rigwell sessions search <query> [--semantic] [--limit <n>] [--cwd <dir>] [--json]");
    const words: string[] = [];
    let mode: "lexical" | "semantic" = "lexical", limit: number | undefined, cwd: string | undefined, json = false;
    for (let i = 0; i < rest.length; i++) {
      const k = rest[i]!;
      if (k === "--semantic") mode = "semantic";
      else if (k === "--limit") limit = Number(rest[++i]);
      else if (k === "--cwd") cwd = resolve(rest[++i] ?? fail("--cwd needs a value"));
      else if (k === "--json") json = true;
      else if (k.startsWith("--")) fail(`unknown option ${k}`);
      else words.push(k);
    }
    if (!words.length) fail("sessions search needs a query");
    if (limit !== undefined && !(limit > 0)) fail("--limit needs a positive number");
    const { searchSessions } = await import("../storage/session-list.ts");
    const hits = await searchSessions(words.join(" "), mode, { cwd, limit });
    if (json) process.stdout.write(JSON.stringify(hits) + "\n");
    else if (!hits.length) process.stdout.write("No matches.\n");
    else for (const h of hits) process.stdout.write(`${h.sessionId}  ${h.title}  (lines ${h.lineStart}-${h.lineEnd}, score ${h.score})\n    ${h.snippet}\n`);
    process.exit(0);
  }
  if (cmd === "eval") return (await import("../eval/cli.ts")).evalMain(argv);
  if (cmd === "import" || cmd === "export") return (await import("../sharing/cli.ts")).sharingMain(cmd, argv);
  if (cmd === "sync") return (await import("../sync/cli.ts")).syncMain(argv);
  if (cmd === "memory") return (await import("../memory/cli.ts")).memoryMain(argv);
  if (cmd === "daemon") {
    daemonCommandActive = true;
    const { installProcessCrashCapture } = await import("../diagnostics/reports.ts");
    installProcessCrashCapture(rigwellHome(), "daemon");
    const { startDaemon, defaultSocketPath } = await import("../daemon/daemon.ts");
    const i = argv.indexOf("--socket");
    const path = i >= 0 ? resolve(argv[i + 1] ?? fail("--socket needs a value")) : defaultSocketPath();
    const si = argv.indexOf("--settings");
    const runtimeSettingsPath = si >= 0 ? resolve(argv[si + 1] ?? fail("--settings needs a value")) : undefined;
    if (argv.includes("--stdio")) return (await import("../machines/stdio.ts")).bridgeDaemonStdio(path);
    const w = argv.indexOf("--ws-port");
    const wsPort = w >= 0 ? Number(argv[w + 1]) : undefined;
    if (w >= 0 && !Number.isInteger(wsPort)) fail("--ws-port needs a port number");
    let d: Awaited<ReturnType<typeof startDaemon>>;
    const stop = () => { void d.stop().then(() => process.exit(0), (e) => { log(`rigwell: shutdown failed: ${(e as Error).message}`); process.exit(1); }); };
    d = await startDaemon({ socketPath: path, log, onShutdown: stop, ...(runtimeSettingsPath ? { runtimeSettingsPath } : {}), ws: argv.includes("--no-ws") ? false : { port: wsPort }, ...(argv.includes("--no-automations") ? { automations: false } : {}), ...(argv.includes("--no-advertise") ? { advertise: false } : {}), ...(argv.includes("--no-background-services") ? { backgroundServices: false } : {}) });
    log(`[daemon] listening on ${d.socketPath}`);
    if (d.wsUrl) log(`[daemon] WebSocket on ${d.wsUrl} (token in ${join(rigwellHome(), "daemon.json")})`);
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }
  if (cmd === undefined || cmd === "tui" || cmd.startsWith("-")) return tui(cmd === "tui" ? argv : cmd === undefined ? [] : [cmd, ...argv]);
  log(USAGE);
  process.exit(2);
}

main().catch(async (e) => {
  if (daemonCommandActive) {
    const { recordCrash } = await import("../diagnostics/reports.ts");
    recordCrash(rigwellHome(), "daemon", "startup", e);
  }
  log(`rigwell: ${(e as Error).message}`);
  await import("../browser/tools.ts").then(({ closeAllBrowsers }) => closeAllBrowsers())
    .catch((error) => log(`rigwell: browser cleanup failed: ${(error as Error).message}`));
  process.exit(2);
});
