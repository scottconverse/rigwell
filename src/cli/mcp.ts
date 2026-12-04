// `rigwell mcp`: standalone CLI for managing MCP servers, OAuth auth, and tool permissions.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { authManager } from "../auth/oauth.ts";
import { projectRoot, readJsonObject } from "../config/levels.ts";
import { hasMcpTokens, signInMcp, signOutMcp } from "../mcp/auth.ts";
import { fromAddParams, loadMcpConfig, removeUserServer, saveUserServer } from "../mcp/config.ts";
import { mcpLlmName } from "../mcp/manager.ts";
import type { AddMcpServerParams, McpServerConfig, McpTransportType } from "../mcp/types.ts";
import { rigwellHome } from "../storage/paths.ts";
import { loadSettings } from "../storage/settings.ts";

const USAGE = `Usage:
  rigwell mcp list [--json]
  rigwell mcp add <name> <urlOrCommand...> [--type http|sse|stdio] [--env KEY=VAL] [--header "K: V"] [--project] [--no-oauth]
  rigwell mcp remove <name> [--project]
  rigwell mcp auth [name] [--sign-out]
  rigwell mcp permissions list [--json]
  rigwell mcp permissions revoke <server> [tool]
  rigwell mcp permissions clear`;

export interface McpCliIo {
  cwd?: string;
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  /** Optional hooks for testing auth without live network. */
  signIn?: typeof signInMcp;
  signOut?: typeof signOutMcp;
  waitLogin?: (loginId: string) => ReturnType<ReturnType<typeof authManager>["waitLogin"]>;
}

interface McpAlwaysAllow {
  tools?: Record<string, string>;
  servers?: string[];
}

function writeJsonAtomic(file: string, obj: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

function serializeServer(c: McpServerConfig): Record<string, unknown> {
  const o: Record<string, unknown> = { type: c.type };
  if (c.type === "stdio") {
    o.command = c.command;
    o.args = c.args ?? [];
    if (c.env && Object.keys(c.env).length) o.env = c.env;
  } else {
    o.url = c.url;
    if (c.headers && Object.keys(c.headers).length) o.headers = c.headers;
    if (c.oauth !== undefined) o.oauth = c.oauth;
  }
  if (c.disabled) o.disabled = true;
  return o;
}

function projectMcpFile(cwd: string): string {
  const root = projectRoot(cwd) ?? path.resolve(cwd);
  return path.join(root, ".rigwell", "mcp.json");
}

function saveProjectServer(cwd: string, c: McpServerConfig): string {
  const file = projectMcpFile(cwd);
  const cur = readJsonObject(file).value ?? {};
  const servers = { ...((cur.mcpServers as Record<string, unknown>) ?? {}), [c.name]: serializeServer(c) };
  writeJsonAtomic(file, { ...cur, mcpServers: servers });
  return file;
}

function removeProjectServer(cwd: string, name: string): boolean {
  const file = projectMcpFile(cwd);
  const cur = readJsonObject(file).value;
  const servers = cur?.mcpServers as Record<string, unknown> | undefined;
  if (!cur || !servers || !(name in servers)) return false;
  const { [name]: _gone, ...rest } = servers;
  writeJsonAtomic(file, { ...cur, mcpServers: rest });
  return true;
}

function userSettingsFile(): string {
  return path.join(rigwellHome(), "settings.json");
}

function readUserSettings(): Record<string, any> {
  try {
    const j = JSON.parse(readFileSync(userSettingsFile(), "utf8"));
    if (j && typeof j === "object" && !Array.isArray(j)) return j;
  } catch { /* new file */ }
  return {};
}

function serverTarget(s: McpServerConfig): string {
  if (s.type === "stdio") return [s.command ?? "", ...(s.args ?? [])].filter(Boolean).join(" ");
  return s.url ?? "";
}

function cmdList(argv: string[], cwd: string, out: (s: string) => void, err: (s: string) => void): number {
  let json = false;
  for (const a of argv) {
    if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else { err(`rigwell mcp list: unknown option ${a}\n`); return 2; }
  }
  const loaded = loadMcpConfig({ cwd });
  const rows = loaded.servers.map((s) => ({
    name: s.name,
    type: s.type,
    source: s.source,
    enabled: !s.disabled,
    disabled: !!s.disabled,
    target: serverTarget(s),
    ...(s.type === "stdio" ? { command: s.command, args: s.args ?? [] } : { url: s.url, hasAuthTokens: hasMcpTokens(s) }),
  }));
  if (json) {
    out(JSON.stringify({ servers: rows, warnings: loaded.warnings, ...(loaded.configError ? { configError: loaded.configError } : {}) }, null, 2) + "\n");
    return 0;
  }
  if (!rows.length) {
    out("No MCP servers configured.\n");
  } else {
    for (const r of rows) {
      const state = r.enabled ? "enabled" : "disabled";
      out(`${r.name}  [${state}]  ${r.type}  (${r.source})  ${r.target}\n`);
    }
  }
  for (const w of loaded.warnings) err(`warning: ${w}\n`);
  return 0;
}

function cmdAdd(argv: string[], cwd: string, out: (s: string) => void, err: (s: string) => void): number {
  let explicitType: McpTransportType | undefined;
  let project = false;
  let noOauth = false;
  let json = false;
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--type") {
      const v = argv[++i];
      if (v !== "http" && v !== "sse" && v !== "stdio") {
        err(`rigwell mcp add: --type must be http, sse, or stdio\n`);
        return 2;
      }
      explicitType = v;
    } else if (a === "--env") {
      const kv = argv[++i];
      const eq = kv ? kv.indexOf("=") : -1;
      if (!kv || eq <= 0) {
        err(`rigwell mcp add: --env requires KEY=VAL\n`);
        return 2;
      }
      env[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (a === "--header") {
      const kv = argv[++i];
      const colon = kv ? kv.indexOf(":") : -1;
      if (!kv || colon <= 0) {
        err(`rigwell mcp add: --header requires "Key: Value"\n`);
        return 2;
      }
      headers[kv.slice(0, colon).trim()] = kv.slice(colon + 1).trim();
    } else if (a === "--project") {
      project = true;
    } else if (a === "--no-oauth") {
      noOauth = true;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    } else if (a.startsWith("-") && positional.length < 2) {
      err(`rigwell mcp add: unknown option ${a}\n`);
      return 2;
    } else {
      positional.push(a);
    }
  }

  const [name, firstTarget, ...restArgs] = positional;
  if (!name || !firstTarget) {
    err("rigwell mcp add: usage: rigwell mcp add <name> <urlOrCommand...> [--type http|sse|stdio] [--env KEY=VAL] [--header \"K: V\"] [--project] [--no-oauth]\n");
    return 2;
  }

  const type: McpTransportType = explicitType ?? (/^https?:\/\//i.test(firstTarget) ? "http" : "stdio");
  const params: AddMcpServerParams =
    type === "stdio"
      ? { name, type, command: firstTarget, args: restArgs, ...(Object.keys(env).length ? { env } : {}) }
      : {
          name,
          type,
          url: firstTarget,
          ...(Object.keys(headers).length ? { headers } : {}),
          ...(noOauth ? { oauth: false } : {}),
        };

  let cfg: McpServerConfig;
  try {
    cfg = fromAddParams(params);
  } catch (e) {
    err(`rigwell mcp add: ${(e as Error).message}\n`);
    return 2;
  }

  if (project) {
    cfg.source = "project";
    const file = saveProjectServer(cwd, cfg);
    if (json) out(JSON.stringify({ added: cfg, scope: "project", file }, null, 2) + "\n");
    else out(`Added project MCP server "${cfg.name}" (${cfg.type}) to ${file}\n`);
  } else {
    cfg.source = "user";
    saveUserServer(cfg);
    const file = path.join(rigwellHome(), "mcp.json");
    if (json) out(JSON.stringify({ added: cfg, scope: "user", file }, null, 2) + "\n");
    else out(`Added user MCP server "${cfg.name}" (${cfg.type}) to ${file}\n`);
  }
  return 0;
}

function cmdRemove(argv: string[], cwd: string, out: (s: string) => void, err: (s: string) => void): number {
  let project = false;
  let json = false;
  const positional: string[] = [];
  for (const a of argv) {
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--project") project = true;
    else if (a === "--json") json = true;
    else if (a.startsWith("-")) { err(`rigwell mcp remove: unknown option ${a}\n`); return 2; }
    else positional.push(a);
  }
  const name = positional[0];
  if (!name) {
    err("rigwell mcp remove: usage: rigwell mcp remove <name> [--project]\n");
    return 2;
  }
  const removed = project ? removeProjectServer(cwd, name) : removeUserServer(name);
  const scope = project ? "project" : "user";
  if (!removed) {
    err(`rigwell mcp remove: no ${scope}-level MCP server named "${name}"\n`);
    return 1;
  }
  if (json) out(JSON.stringify({ removed: name, scope }, null, 2) + "\n");
  else out(`Removed ${scope} MCP server "${name}".\n`);
  return 0;
}

async function cmdAuth(argv: string[], cwd: string, io: McpCliIo, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  let signOut = false;
  let json = false;
  const positional: string[] = [];
  for (const a of argv) {
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--sign-out") signOut = true;
    else if (a === "--json") json = true;
    else if (a.startsWith("-")) { err(`rigwell mcp auth: unknown option ${a}\n`); return 2; }
    else positional.push(a);
  }
  const loaded = loadMcpConfig({ cwd });
  const name = positional[0];
  const doSignOut = io.signOut ?? signOutMcp;
  const doSignIn = io.signIn ?? signInMcp;
  const doWait = io.waitLogin ?? ((id: string) => authManager().waitLogin(id));

  if (!name) {
    const remote = loaded.servers.filter((s) => s.type !== "stdio");
    if (signOut) {
      let count = 0;
      for (const s of remote) if (doSignOut(s)) count++;
      if (json) out(JSON.stringify({ signedOutCount: count }, null, 2) + "\n");
      else out(count ? `Signed out of ${count} MCP server(s).\n` : "No stored MCP tokens found.\n");
      return 0;
    }
    const rows = remote.map((s) => ({
      name: s.name,
      type: s.type,
      url: s.url,
      oauthEnabled: s.oauth !== false,
      signedIn: hasMcpTokens(s),
    }));
    if (json) {
      out(JSON.stringify({ servers: rows }, null, 2) + "\n");
      return 0;
    }
    if (!rows.length) {
      out("No remote MCP servers configured.\n");
      return 0;
    }
    for (const r of rows) {
      const state = !r.oauthEnabled ? "oauth disabled" : r.signedIn ? "signed in" : "not signed in";
      out(`${r.name}  [${state}]  ${r.url}\n`);
    }
    return 0;
  }

  const server = loaded.servers.find((s) => s.name === name);
  if (!server) {
    err(`rigwell mcp auth: MCP server "${name}" not found\n`);
    return 1;
  }
  if (server.type === "stdio") {
    err(`rigwell mcp auth: server "${name}" uses stdio transport and does not support OAuth\n`);
    return 1;
  }

  if (signOut) {
    const removed = doSignOut(server);
    if (json) out(JSON.stringify({ name, signedOut: removed }, null, 2) + "\n");
    else out(removed ? `Signed out of MCP server "${name}".\n` : `No stored sign-in for MCP server "${name}".\n`);
    return 0;
  }

  try {
    const st = await doSignIn(server);
    if (st.url) {
      err(`Open this URL in your browser to sign in to MCP server "${name}":\n\n  ${st.url}\n\nWaiting for sign-in...\n`);
    }
    const end = await doWait(st.loginId);
    if (end.state === "complete") {
      if (json) out(JSON.stringify({ name, state: "complete" }, null, 2) + "\n");
      else out(`Signed in to MCP server "${name}".\n`);
      return 0;
    }
    err(`rigwell mcp auth: sign-in ${end.state}: ${end.error ?? name}\n`);
    return 1;
  } catch (e) {
    err(`rigwell mcp auth: ${(e as Error).message}\n`);
    return 1;
  }
}

function cmdPermissions(argv: string[], cwd: string, out: (s: string) => void, err: (s: string) => void): number {
  const [action, ...rest] = argv;
  if (!action || action === "-h" || action === "--help") {
    out(USAGE + "\n");
    return action ? 0 : 2;
  }

  if (action === "list") {
    let json = false;
    for (const a of rest) {
      if (a === "--json") json = true;
      else { err(`rigwell mcp permissions list: unknown option ${a}\n`); return 2; }
    }
    const merged = (loadSettings({ cwd }).settings.mcpAlwaysAllow ?? {}) as McpAlwaysAllow;
    const servers = [...(merged.servers ?? [])];
    const tools = { ...(merged.tools ?? {}) };
    if (json) {
      out(JSON.stringify({ servers, tools }, null, 2) + "\n");
      return 0;
    }
    if (!servers.length && !Object.keys(tools).length) {
      out("No MCP always-allow permissions configured.\n");
      return 0;
    }
    if (servers.length) {
      out("Allowed servers:\n");
      for (const s of servers) out(`  ${s}\n`);
    }
    if (Object.keys(tools).length) {
      out("Allowed tools:\n");
      for (const [k, impact] of Object.entries(tools)) out(`  ${k} (${impact})\n`);
    }
    return 0;
  }

  if (action === "revoke") {
    const [server, tool] = rest;
    if (!server) {
      err("rigwell mcp permissions revoke: usage: rigwell mcp permissions revoke <server> [tool]\n");
      return 2;
    }
    const cur = readUserSettings();
    const allow: McpAlwaysAllow = {
      tools: { ...(cur.mcpAlwaysAllow?.tools ?? {}) },
      servers: [...(cur.mcpAlwaysAllow?.servers ?? [])],
    };
    let changed = false;
    if (tool) {
      const llmKey = mcpLlmName(server, tool);
      const rawKey = `${server}__${tool}`;
      for (const k of new Set([llmKey, rawKey])) {
        if (k in allow.tools!) {
          delete allow.tools![k];
          changed = true;
        }
      }
    } else {
      const beforeServers = allow.servers!.length;
      allow.servers = allow.servers!.filter((s) => s !== server);
      if (allow.servers.length !== beforeServers) changed = true;
      const sanitizedPrefix = `${server.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
      const rawPrefix = `${server}__`;
      for (const k of Object.keys(allow.tools!)) {
        if (k.startsWith(sanitizedPrefix) || k.startsWith(rawPrefix)) {
          delete allow.tools![k];
          changed = true;
        }
      }
    }
    if (!changed) {
      err(`rigwell mcp permissions revoke: no matching permission found for ${tool ? `${server}/${tool}` : server}\n`);
      return 1;
    }
    writeJsonAtomic(userSettingsFile(), { ...cur, mcpAlwaysAllow: allow });
    out(`Revoked MCP permission for ${tool ? `${server}/${tool}` : server}.\n`);
    return 0;
  }

  if (action === "clear") {
    const cur = readUserSettings();
    writeJsonAtomic(userSettingsFile(), { ...cur, mcpAlwaysAllow: { tools: {}, servers: [] } });
    out("Cleared all MCP always-allow permissions.\n");
    return 0;
  }

  err(`rigwell mcp permissions: unknown action "${action}"\n${USAGE}\n`);
  return 2;
}

export async function mcpMain(argv: string[], io: McpCliIo = {}): Promise<number> {
  const cwd = path.resolve(io.cwd ?? process.cwd());
  const out = io.stdout ?? ((s: string) => process.stdout.write(s));
  const err = io.stderr ?? ((s: string) => process.stderr.write(s));

  const [sub, ...rest] = argv;
  if (!sub || sub === "-h" || sub === "--help") {
    out(USAGE + "\n");
    return sub ? 0 : 2;
  }

  switch (sub) {
    case "list":
      return cmdList(rest, cwd, out, err);
    case "add":
      return cmdAdd(rest, cwd, out, err);
    case "remove":
      return cmdRemove(rest, cwd, out, err);
    case "auth":
      return cmdAuth(rest, cwd, io, out, err);
    case "permissions":
      return cmdPermissions(rest, cwd, out, err);
    default:
      err(`rigwell mcp: unknown subcommand "${sub}"\n${USAGE}\n`);
      return 2;
  }
}
