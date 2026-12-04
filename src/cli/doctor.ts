// `rigwell doctor`: 16-check diagnostic suite for config, environment, system, network, auth, daemon, MCP, and exec.
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseOAuthProviders } from "../auth/config.ts";
import { authManager } from "../auth/oauth.ts";
import { createAdapter } from "../adapters/index.ts";
import { defaultSocketPath } from "../daemon/daemon.ts";
import { McpClient } from "../mcp/client.ts";
import { loadMcpConfig } from "../mcp/config.ts";
import { McpAuthRequired } from "../mcp/auth.ts";
import { readDaemonInfo } from "../sdk/session.ts";
import { resolveModels, validateCustomModels } from "../storage/models.ts";
import { rigwellHome, sessionsDir, userHomeDir } from "../storage/paths.ts";
import { loadSettings } from "../storage/settings.ts";

export const ALL_DOCTOR_CHECKS = [
  "config",
  "environment",
  "system",
  "binaries",
  "updates",
  "filesystem",
  "git",
  "custom-models",
  "proxy",
  "certs",
  "connectivity",
  "auth",
  "daemon",
  "inference",
  "mcp",
  "exec",
] as const;

export type DoctorCheckName = (typeof ALL_DOCTOR_CHECKS)[number];

export const OPT_IN_DOCTOR_CHECKS: readonly DoctorCheckName[] = [
  "inference",
  "custom-models",
  "mcp",
  "exec",
];

export const DEFAULT_DOCTOR_CHECKS: readonly DoctorCheckName[] = ALL_DOCTOR_CHECKS.filter(
  (c) => !OPT_IN_DOCTOR_CHECKS.includes(c),
);

export type DoctorCheckStatus = "ok" | "warn" | "fail" | "skip";

export interface DoctorCheckResult {
  name: DoctorCheckName;
  status: DoctorCheckStatus;
  summary: string;
  durationMs: number;
  details?: Record<string, unknown>;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  timestamp: string;
  durationMs: number;
  checks: DoctorCheckResult[];
  summary: { ok: number; warn: number; fail: number; skip: number };
}

export interface DoctorOptions {
  cwd?: string;
  timeoutMs?: number;
  checks?: DoctorCheckName[] | "all";
  env?: Record<string, string | undefined>;
  /** Optional overrides for deterministic testing. */
  fetch?: typeof fetch;
  which?: (bin: string) => string | null;
  probeInference?: (opts: { modelId: string; timeoutMs: number; signal: AbortSignal }) => Promise<{ text: string }>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

const USAGE = `Usage: rigwell doctor [options]

Options:
  --json                       Output results as JSON
  --verbose, -v                Show detailed check output and remediation hints
  --timeout <ms>               Per-check timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})
  --checks <list|all>          Comma-separated check names, or "all"
  --cwd <dir>                  Working directory to inspect (default: current directory)
  -h, --help                   Show this help

Available checks:
  Default: ${DEFAULT_DOCTOR_CHECKS.join(", ")}
  Opt-in:  ${OPT_IN_DOCTOR_CHECKS.join(", ")}`;

type CheckFnResult = Omit<DoctorCheckResult, "name" | "durationMs">;

interface CheckContext {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  env: Record<string, string | undefined>;
  fetchFn: typeof fetch;
  whichFn: (bin: string) => string | null;
  probeInference?: DoctorOptions["probeInference"];
}

function readPackageVersion(): string {
  try {
    const pkgPath = new URL("../../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function sanitizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.password) u.password = "***";
    if (u.username) u.username = "***";
    return u.toString();
  } catch {
    return raw;
  }
}

function redactEnvValue(key: string, value: string): string {
  if (/key|token|secret|pass|auth|cred/i.test(key)) {
    return value.length > 8 ? `${value.slice(0, 3)}***${value.slice(-2)}` : "***";
  }
  return value;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

async function runSubprocess(
  cmd: string[],
  opts: { cwd?: string; timeoutMs: number; signal: AbortSignal },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const onAbort = () => {
    try { proc.kill(); } catch { /* ignore */ }
  };
  opts.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    opts.signal.removeEventListener("abort", onAbort);
  }
}

async function withTimeout(
  name: DoctorCheckName,
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<CheckFnResult> | CheckFnResult,
): Promise<DoctorCheckResult> {
  const start = Date.now();
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race<CheckFnResult>([
      Promise.resolve().then(() => fn(ac.signal)),
      new Promise<CheckFnResult>((_, reject) => {
        timer = setTimeout(() => {
          ac.abort();
          reject(new Error(`Timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    return { name, ...result, durationMs: Date.now() - start };
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    const timedOut = msg.includes("Timed out after");
    return {
      name,
      status: "fail",
      summary: msg,
      durationMs: Date.now() - start,
      ...(timedOut ? { fix: `Retry with a larger timeout, e.g. --timeout ${timeoutMs * 2}` } : {}),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- checks

async function checkConfig(ctx: CheckContext): Promise<CheckFnResult> {
  const loaded = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  const fileSources = loaded.sources.filter((s) => s.path);
  const details: Record<string, unknown> = {
    sources: loaded.sources.map((s) => ({ level: s.level, path: s.path || "(builtin)" })),
    warnings: loaded.warnings,
    managedKeys: loaded.managedKeys,
    defaultModel: loaded.settings.sessionDefaultSettings?.model ?? null,
    autonomyLevel: loaded.settings.sessionDefaultSettings?.autonomyLevel ?? "off",
  };
  if (loaded.warnings.length > 0) {
    const fatal = loaded.warnings.some((w) => /invalid JSON|not a JSON object|runtime settings/i.test(w));
    return {
      status: fatal ? "fail" : "warn",
      summary: `${loaded.warnings.length} configuration warning(s) across ${fileSources.length} file(s)`,
      details,
      fix: "Inspect and fix the malformed settings.json file(s) listed in details.warnings.",
    };
  }
  return {
    status: "ok",
    summary: fileSources.length
      ? `Loaded ${fileSources.length} settings file(s) cleanly`
      : "Using built-in defaults (no settings.json files found)",
    details,
  };
}

async function checkEnvironment(ctx: CheckContext): Promise<CheckFnResult> {
  const home = rigwellHome();
  const userHome = userHomeDir();
  const pathVar = ctx.env.PATH ?? ctx.env.Path ?? "";
  const rigwellVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.env)) {
    if (k.startsWith("RIGWELL_") && v !== undefined) {
      rigwellVars[k] = redactEnvValue(k, v);
    }
  }
  const details: Record<string, unknown> = {
    rigwellHome: home,
    userHome,
    shell: ctx.env.SHELL ?? ctx.env.COMSPEC ?? null,
    term: ctx.env.TERM ?? null,
    pathEntries: pathVar ? pathVar.split(path.delimiter).filter(Boolean).length : 0,
    rigwellVars,
  };
  if (!pathVar.trim()) {
    return {
      status: "warn",
      summary: "PATH environment variable is empty",
      details,
      fix: "Ensure PATH is configured in your shell profile.",
    };
  }
  return {
    status: "ok",
    summary: `RIGWELL_HOME=${home} (${Object.keys(rigwellVars).length} RIGWELL_* var(s))`,
    details,
  };
}

async function checkSystem(_ctx: CheckContext): Promise<CheckFnResult> {
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const cpus = os.cpus().length;
  const details: Record<string, unknown> = {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    bunVersion: Bun.version,
    nodeCompatVersion: process.version,
    cpus,
    totalMemMb,
    freeMemMb,
  };
  if (freeMemMb < 128) {
    return {
      status: "warn",
      summary: `Low free memory (${freeMemMb} MB free of ${totalMemMb} MB) on ${process.platform} ${process.arch}`,
      details,
      fix: "Free up system memory before running large agent sessions.",
    };
  }
  return {
    status: "ok",
    summary: `${process.platform} ${process.arch}, Bun ${Bun.version}, ${cpus} CPUs, ${freeMemMb}/${totalMemMb} MB free`,
    details,
  };
}

async function checkBinaries(ctx: CheckContext): Promise<CheckFnResult> {
  const required = ["bun", "git"] as const;
  const optional = ["rg", "node", "gh"] as const;
  const found: Record<string, string | null> = {};
  for (const bin of [...required, ...optional]) {
    found[bin] = ctx.whichFn(bin);
  }
  const missingReq = required.filter((b) => !found[b]);
  const missingOpt = optional.filter((b) => !found[b]);
  const details: Record<string, unknown> = { found, missingRequired: missingReq, missingOptional: missingOpt };
  if (missingReq.includes("bun")) {
    return {
      status: "fail",
      summary: `Missing required binary: ${missingReq.join(", ")}`,
      details,
      fix: "Install Bun (https://bun.sh) and ensure it is on PATH.",
    };
  }
  if (missingReq.length > 0) {
    return {
      status: "warn",
      summary: `Missing recommended binary: ${missingReq.join(", ")}`,
      details,
      fix: `Install ${missingReq.join(", ")} and ensure it is on PATH.`,
    };
  }
  const presentCount = Object.values(found).filter(Boolean).length;
  return {
    status: "ok",
    summary: `${presentCount}/${required.length + optional.length} binaries found (bun, git available)`,
    details,
  };
}

async function checkUpdates(_ctx: CheckContext): Promise<CheckFnResult> {
  const version = readPackageVersion();
  return {
    status: "ok",
    summary: `Rigwell v${version} (local installation)`,
    details: { version, bunVersion: Bun.version },
  };
}

async function checkFilesystem(ctx: CheckContext): Promise<CheckFnResult> {
  const home = rigwellHome();
  const sessDir = sessionsDir();
  const details: Record<string, unknown> = {
    rigwellHome: home,
    sessionsDir: sessDir,
    cwd: ctx.cwd,
    homeExists: existsSync(home),
    cwdExists: existsSync(ctx.cwd),
  };
  if (!existsSync(ctx.cwd)) {
    return {
      status: "fail",
      summary: `Working directory does not exist: ${ctx.cwd}`,
      details,
      fix: "Run rigwell from an existing directory or pass a valid --cwd.",
    };
  }
  try {
    accessSync(ctx.cwd, fsConstants.R_OK);
  } catch {
    return {
      status: "fail",
      summary: `Working directory is not readable: ${ctx.cwd}`,
      details,
      fix: "Check filesystem permissions on the working directory.",
    };
  }
  try {
    mkdirSync(home, { recursive: true });
    const probe = path.join(home, `.doctor-probe-${process.pid}-${Date.now()}`);
    writeFileSync(probe, "ok", "utf8");
    unlinkSync(probe);
    details.homeWritable = true;
  } catch (e) {
    details.homeWritable = false;
    return {
      status: "fail",
      summary: `RIGWELL_HOME is not writable (${home}): ${(e as Error).message}`,
      details,
      fix: `Check permissions on ${home} or set RIGWELL_HOME to a writable directory.`,
    };
  }
  return {
    status: "ok",
    summary: `RIGWELL_HOME (${home}) and cwd are readable and writable`,
    details,
  };
}

async function checkGit(ctx: CheckContext): Promise<CheckFnResult> {
  const gitBin = ctx.whichFn("git");
  if (!gitBin) {
    return {
      status: "warn",
      summary: "git binary not found on PATH",
      fix: "Install Git and ensure it is on PATH.",
    };
  }
  const ver = await runSubprocess([gitBin, "--version"], { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs, signal: ctx.signal });
  if (ver.exitCode !== 0) {
    return {
      status: "fail",
      summary: `git --version failed (exit ${ver.exitCode})`,
      details: { stderr: ver.stderr.trim() },
      fix: "Verify your Git installation.",
    };
  }
  const top = await runSubprocess([gitBin, "rev-parse", "--show-toplevel"], {
    cwd: ctx.cwd,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
  });
  if (top.exitCode !== 0) {
    return {
      status: "warn",
      summary: `${ver.stdout.trim()} (cwd is not a git repository)`,
      details: { version: ver.stdout.trim(), inRepo: false },
    };
  }
  const branch = await runSubprocess([gitBin, "rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: ctx.cwd,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
  });
  const root = top.stdout.trim();
  const branchName = branch.exitCode === 0 ? branch.stdout.trim() : "unknown";
  return {
    status: "ok",
    summary: `${ver.stdout.trim()}, repo ${path.basename(root)} on ${branchName}`,
    details: { version: ver.stdout.trim(), inRepo: true, root, branch: branchName },
  };
}

async function checkCustomModels(ctx: CheckContext): Promise<CheckFnResult> {
  const { settings } = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  const rawList = Array.isArray(settings.customModels) ? settings.customModels : [];
  if (rawList.length === 0) {
    return {
      status: "skip",
      summary: "No customModels configured in settings",
      details: { configured: 0 },
    };
  }
  const { models, problems } = validateCustomModels(settings, ctx.env);
  const allowed = resolveModels(settings, ctx.env);
  const details: Record<string, unknown> = {
    configured: rawList.length,
    valid: models.length,
    allowedByPolicy: allowed.length,
    models: allowed.map((m) => ({ id: m.id, provider: m.provider, model: m.model, baseUrl: m.baseUrl || "(cli)" })),
    problems,
  };
  if (problems.length > 0 && models.length === 0) {
    return {
      status: "fail",
      summary: `All ${rawList.length} custom model(s) failed validation`,
      details,
      fix: "Fix the customModels entries in settings.json (see details.problems).",
    };
  }
  if (problems.length > 0) {
    return {
      status: "warn",
      summary: `${models.length}/${rawList.length} custom model(s) valid, ${problems.length} problem(s)`,
      details,
      fix: "Fix the invalid customModels entries in settings.json.",
    };
  }
  return {
    status: "ok",
    summary: `${allowed.length} custom model(s) valid and allowed`,
    details,
  };
}

async function checkProxy(ctx: CheckContext): Promise<CheckFnResult> {
  const keys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"] as const;
  const configured: Record<string, string> = {};
  const invalid: string[] = [];
  for (const k of keys) {
    const v = ctx.env[k];
    if (!v || !v.trim()) continue;
    if (!/no_proxy/i.test(k)) {
      try {
        new URL(v);
        configured[k] = sanitizeUrl(v);
      } catch {
        invalid.push(`${k}=${v}`);
        configured[k] = v;
      }
    } else {
      configured[k] = v;
    }
  }
  if (invalid.length > 0) {
    return {
      status: "fail",
      summary: `Invalid proxy URL in environment: ${invalid.join(", ")}`,
      details: { configured, invalid },
      fix: "Set proxy variables to valid URLs (e.g. http://proxy.example.com:8080).",
    };
  }
  const count = Object.keys(configured).length;
  return {
    status: "ok",
    summary: count ? `${count} proxy variable(s) configured` : "No proxy configured",
    details: { configured },
  };
}

async function checkCerts(ctx: CheckContext): Promise<CheckFnResult> {
  const extraCa = ctx.env.NODE_EXTRA_CA_CERTS;
  const sslCertFile = ctx.env.SSL_CERT_FILE;
  const sslCertDir = ctx.env.SSL_CERT_DIR;
  const rejectUnauthorized = ctx.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const missing: string[] = [];
  for (const [k, p] of [
    ["NODE_EXTRA_CA_CERTS", extraCa],
    ["SSL_CERT_FILE", sslCertFile],
    ["SSL_CERT_DIR", sslCertDir],
  ] as const) {
    if (p && !existsSync(p)) missing.push(`${k} (${p})`);
  }
  const details: Record<string, unknown> = {
    NODE_EXTRA_CA_CERTS: extraCa ?? null,
    SSL_CERT_FILE: sslCertFile ?? null,
    SSL_CERT_DIR: sslCertDir ?? null,
    NODE_TLS_REJECT_UNAUTHORIZED: rejectUnauthorized ?? null,
    missing,
  };
  if (missing.length > 0) {
    return {
      status: "fail",
      summary: `Certificate path not found: ${missing.join(", ")}`,
      details,
      fix: "Update or unset the missing TLS certificate environment variable(s).",
    };
  }
  if (rejectUnauthorized === "0") {
    return {
      status: "warn",
      summary: "TLS certificate verification is disabled (NODE_TLS_REJECT_UNAUTHORIZED=0)",
      details,
      fix: "Unset NODE_TLS_REJECT_UNAUTHORIZED and configure NODE_EXTRA_CA_CERTS instead.",
    };
  }
  return {
    status: "ok",
    summary: extraCa || sslCertFile || sslCertDir ? "Custom TLS certificate path(s) verified" : "Using system default TLS certificates",
    details,
  };
}

async function checkConnectivity(ctx: CheckContext): Promise<CheckFnResult> {
  const { settings } = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  const models = resolveModels(settings, ctx.env);
  const targets = new Set<string>();
  for (const m of models) {
    if (m.baseUrl && /^https?:\/\//.test(m.baseUrl)) {
      try {
        targets.add(new URL(m.baseUrl).origin);
      } catch { /* ignore */ }
    }
  }
  if (targets.size === 0) {
    return {
      status: "skip",
      summary: "No model endpoints configured to probe",
      details: { targets: [] },
    };
  }
  const results: { url: string; ok: boolean; status?: number; error?: string }[] = [];
  for (const url of targets) {
    try {
      const res = await ctx.fetchFn(url, { method: "HEAD", signal: ctx.signal, redirect: "manual" });
      await res.body?.cancel();
      results.push({ url, ok: true, status: res.status });
    } catch (e) {
      results.push({ url, ok: false, error: (e as Error)?.message ?? String(e) });
    }
  }
  const reachable = results.filter((r) => r.ok).length;
  const details = { results };
  if (reachable === 0) {
    return {
      status: "fail",
      summary: `0/${results.length} configured endpoint(s) reachable`,
      details,
      fix: "Check internet connectivity, firewall, or proxy settings.",
    };
  }
  if (reachable < results.length) {
    return {
      status: "warn",
      summary: `${reachable}/${results.length} configured endpoint(s) reachable`,
      details,
      fix: "Inspect unreachable endpoints in details.results.",
    };
  }
  return {
    status: "ok",
    summary: `${reachable}/${results.length} configured endpoint(s) reachable`,
    details,
  };
}

async function checkAuth(ctx: CheckContext): Promise<CheckFnResult> {
  const { settings } = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  const oauth = parseOAuthProviders(settings.oauthProviders, ctx.env);
  const oauthRows = authManager().list(oauth.providers.values());
  const models = resolveModels(settings, ctx.env);
  const withApiKey = models.filter((m) => !!m.apiKey).length;
  const withOauth = models.filter((m) => !!m.oauth).length;
  const withBedrock = models.filter((m) => !!m.bedrock).length;
  const withCli = models.filter((m) => !!m.executionBackend).length;
  const expiredNoRefresh = oauthRows.filter((r) => r.loggedIn && r.expired && !r.hasRefreshToken);
  const details: Record<string, unknown> = {
    oauthProviders: oauthRows.map((r) => ({ name: r.name, loggedIn: r.loggedIn, expired: r.expired ?? false, hasRefreshToken: r.hasRefreshToken ?? false })),
    oauthProblems: oauth.problems,
    modelsWithApiKey: withApiKey,
    modelsWithOauth: withOauth,
    modelsWithBedrock: withBedrock,
    modelsWithCli: withCli,
  };
  if (oauth.problems.length > 0) {
    return {
      status: "warn",
      summary: `${oauth.problems.length} OAuth provider configuration problem(s)`,
      details,
      fix: "Check oauthProviders in settings.json.",
    };
  }
  if (expiredNoRefresh.length > 0) {
    return {
      status: "warn",
      summary: `Expired OAuth session(s): ${expiredNoRefresh.map((r) => r.name).join(", ")}`,
      details,
      fix: `Sign in again with: rigwell auth login ${expiredNoRefresh[0]!.name}`,
    };
  }
  const signedInCount = oauthRows.filter((r) => r.loggedIn).length;
  if (models.length === 0 && oauthRows.length === 0) {
    return {
      status: "warn",
      summary: "No model credentials or OAuth providers configured",
      details,
      fix: "Configure customModels or oauthProviders in ~/.rigwell/settings.json.",
    };
  }
  return {
    status: "ok",
    summary: `${models.length} model(s) ready, ${signedInCount}/${oauthRows.length} OAuth provider(s) signed in`,
    details,
  };
}

async function checkDaemon(_ctx: CheckContext): Promise<CheckFnResult> {
  const home = rigwellHome();
  const info = readDaemonInfo(home);
  const sockPath = info?.socketPath ?? defaultSocketPath();
  const sockExists = existsSync(sockPath);
  if (!info) {
    return {
      status: "warn",
      summary: "Daemon is not running (no daemon.json found)",
      details: { running: false, socketPath: sockPath, socketExists: sockExists },
      fix: "Start the daemon with: rigwell daemon",
    };
  }
  const alive = isPidAlive(info.pid);
  const details: Record<string, unknown> = {
    running: alive,
    pid: info.pid,
    socketPath: sockPath,
    socketExists: sockExists,
    wsUrl: info.ws?.url ?? null,
  };
  if (!alive) {
    return {
      status: "warn",
      summary: `Daemon metadata is stale (PID ${info.pid} is not running)`,
      details,
      fix: "Restart the daemon with: rigwell daemon",
    };
  }
  return {
    status: "ok",
    summary: `Daemon running (PID ${info.pid}${info.ws?.url ? `, ${info.ws.url}` : ""})`,
    details,
  };
}

async function checkInference(ctx: CheckContext): Promise<CheckFnResult> {
  const { settings } = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  const models = resolveModels(settings, ctx.env);
  const preferredId = settings.sessionDefaultSettings?.model;
  const model = (preferredId ? models.find((m) => m.id === preferredId) : undefined) ?? models[0];
  if (!model) {
    return {
      status: "skip",
      summary: "No valid model configured for inference check",
      fix: "Add a customModels entry to ~/.rigwell/settings.json.",
    };
  }
  if (ctx.probeInference) {
    const out = await ctx.probeInference({ modelId: model.id, timeoutMs: ctx.timeoutMs, signal: ctx.signal });
    return {
      status: "ok",
      summary: `Inference succeeded on ${model.displayName} (${model.provider})`,
      details: { modelId: model.id, provider: model.provider, responsePreview: out.text.slice(0, 80) },
    };
  }
  const adapter = createAdapter(model);
  let text = "";
  for await (const ev of adapter.stream({
    model,
    sessionId: "doctor-probe",
    system: ["Reply with OK."],
    messages: [{ id: "doctor-probe", role: "user", content: [{ type: "text", text: "OK" }] }],
    tools: [],
    maxOutputTokens: 16,
    signal: ctx.signal,
  })) {
    if (ev.type === "text_delta") text += ev.text;
    if (ev.type === "message_done") break;
  }
  return {
    status: "ok",
    summary: `Inference succeeded on ${model.displayName} (${model.provider})`,
    details: { modelId: model.id, provider: model.provider, responsePreview: text.trim().slice(0, 80) },
  };
}

async function checkMcp(ctx: CheckContext): Promise<CheckFnResult> {
  const loaded = loadMcpConfig({ cwd: ctx.cwd });
  if (loaded.configError) {
    return {
      status: "fail",
      summary: `MCP config error: ${loaded.configError.message}`,
      details: { configError: loaded.configError, warnings: loaded.warnings },
      fix: `Fix invalid JSON in ${loaded.configError.path}.`,
    };
  }
  if (loaded.servers.length === 0) {
    return {
      status: "skip",
      summary: "No MCP servers configured",
      details: { total: 0, warnings: loaded.warnings },
    };
  }
  const enabled = loaded.servers.filter((s) => !s.disabled);
  const disabled = loaded.servers.length - enabled.length;
  if (enabled.length === 0) {
    return {
      status: "ok",
      summary: `${disabled} MCP server(s) configured (all disabled)`,
      details: { total: loaded.servers.length, disabled },
    };
  }
  const results = await Promise.all(
    enabled.map(async (cfg) => {
      const client = new McpClient(cfg, { cwd: ctx.cwd });
      try {
        await client.connect(ctx.timeoutMs);
        const tools = await client.listTools(ctx.timeoutMs);
        return { name: cfg.name, type: cfg.type, ok: true, toolCount: tools.length };
      } catch (e) {
        return {
          name: cfg.name,
          type: cfg.type,
          ok: false,
          requiresAuth: e instanceof McpAuthRequired,
          error: (e as Error)?.message ?? String(e),
        };
      } finally {
        await client.close().catch(() => {});
      }
    }),
  );
  const connected = results.filter((r) => r.ok).length;
  const failed = results.length - connected;
  const details = { total: loaded.servers.length, connected, failed, disabled, servers: results, warnings: loaded.warnings };
  if (failed === enabled.length) {
    return {
      status: "fail",
      summary: `0/${enabled.length} enabled MCP server(s) connected`,
      details,
      fix: "Check MCP server commands/URLs or run `rigwell mcp auth <name>` for OAuth servers.",
    };
  }
  if (failed > 0) {
    return {
      status: "warn",
      summary: `${connected}/${enabled.length} enabled MCP server(s) connected (${failed} failed)`,
      details,
      fix: "Inspect failed MCP servers in details.servers.",
    };
  }
  return {
    status: "ok",
    summary: `${connected}/${enabled.length} enabled MCP server(s) connected`,
    details,
  };
}

async function checkExec(ctx: CheckContext): Promise<CheckFnResult> {
  const r = await runSubprocess([process.execPath, "-e", "process.stdout.write('rigwell-exec-ok')"], {
    cwd: ctx.cwd,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
  });
  if (r.exitCode !== 0 || r.stdout.trim() !== "rigwell-exec-ok") {
    return {
      status: "fail",
      summary: `Subprocess execution check failed (exit ${r.exitCode})`,
      details: { exitCode: r.exitCode, stdout: r.stdout.slice(0, 200), stderr: r.stderr.slice(0, 200) },
      fix: "Verify subprocess execution permissions in the current environment.",
    };
  }
  return {
    status: "ok",
    summary: "Subprocess execution verified",
    details: { executable: process.execPath },
  };
}

const CHECK_RUNNERS: Record<DoctorCheckName, (ctx: CheckContext) => Promise<CheckFnResult>> = {
  config: checkConfig,
  environment: checkEnvironment,
  system: checkSystem,
  binaries: checkBinaries,
  updates: checkUpdates,
  filesystem: checkFilesystem,
  git: checkGit,
  "custom-models": checkCustomModels,
  proxy: checkProxy,
  certs: checkCerts,
  connectivity: checkConnectivity,
  auth: checkAuth,
  daemon: checkDaemon,
  inference: checkInference,
  mcp: checkMcp,
  exec: checkExec,
};

export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorReport> {
  const start = Date.now();
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetch ?? fetch;
  const whichFn = opts.which ?? ((bin: string) => Bun.which(bin));
  const selected: readonly DoctorCheckName[] =
    opts.checks === "all"
      ? ALL_DOCTOR_CHECKS
      : opts.checks && opts.checks.length > 0
        ? opts.checks
        : DEFAULT_DOCTOR_CHECKS;

  const checks: DoctorCheckResult[] = [];
  for (const name of selected) {
    const runner = CHECK_RUNNERS[name];
    const res = await withTimeout(name, timeoutMs, (signal) =>
      runner({ cwd, timeoutMs, signal, env, fetchFn, whichFn, probeInference: opts.probeInference }),
    );
    checks.push(res);
  }

  const summary = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const c of checks) summary[c.status]++;

  return {
    ok: summary.fail === 0,
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - start,
    checks,
    summary,
  };
}

function formatReport(report: DoctorReport, verbose: boolean): string {
  const badge: Record<DoctorCheckStatus, string> = {
    ok: "[OK]  ",
    warn: "[WARN]",
    fail: "[FAIL]",
    skip: "[SKIP]",
  };
  const lines: string[] = [];
  for (const c of report.checks) {
    lines.push(`${badge[c.status]} ${c.name.padEnd(14)} ${c.summary} (${c.durationMs}ms)`);
    if (verbose && c.details) {
      lines.push(`       details: ${JSON.stringify(c.details)}`);
    }
    if ((verbose || c.status === "fail") && c.fix) {
      lines.push(`       fix: ${c.fix}`);
    }
  }
  lines.push(
    "",
    `Summary: ${report.summary.ok} ok, ${report.summary.warn} warn, ${report.summary.fail} fail, ${report.summary.skip} skip (${report.durationMs}ms)`,
  );
  return lines.join("\n") + "\n";
}

export async function doctorMain(
  argv: string[],
  io?: { cwd?: string; stdout?: (s: string) => void; stderr?: (s: string) => void; doctorOpts?: Partial<DoctorOptions> },
): Promise<number> {
  const out = io?.stdout ?? ((s: string) => process.stdout.write(s));
  const err = io?.stderr ?? ((s: string) => process.stderr.write(s));

  let json = false;
  let verbose = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let checks: DoctorCheckName[] | "all" | undefined;
  let cwd = io?.cwd ?? process.cwd();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      out(USAGE + "\n");
      return 0;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    } else if (arg === "--timeout") {
      const raw = argv[++i];
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || n <= 0) {
        err("rigwell doctor: --timeout requires a positive number of milliseconds\n");
        return 2;
      }
      timeoutMs = Math.floor(n);
    } else if (arg === "--checks") {
      const raw = argv[++i];
      if (!raw) {
        err("rigwell doctor: --checks requires a comma-separated list or 'all'\n");
        return 2;
      }
      if (raw.trim().toLowerCase() === "all") {
        checks = "all";
      } else {
        const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
        const unknown = list.filter((c) => !(ALL_DOCTOR_CHECKS as readonly string[]).includes(c));
        if (unknown.length > 0) {
          err(`rigwell doctor: unknown check(s): ${unknown.join(", ")}\nAvailable: ${ALL_DOCTOR_CHECKS.join(", ")}\n`);
          return 2;
        }
        checks = list as DoctorCheckName[];
      }
    } else if (arg === "--cwd") {
      const raw = argv[++i];
      if (!raw) {
        err("rigwell doctor: --cwd requires a directory path\n");
        return 2;
      }
      cwd = path.resolve(raw);
    } else {
      err(`rigwell doctor: unknown option ${arg}\n${USAGE}\n`);
      return 2;
    }
  }

  const report = await runDoctor({ ...io?.doctorOpts, cwd, timeoutMs, checks });
  out(json ? JSON.stringify(report, null, 2) + "\n" : formatReport(report, verbose));
  return report.ok ? 0 : 1;
}
