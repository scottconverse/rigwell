// Rigwell glue for the model-setup kit: the `model_setup_*` daemon methods.
// Screens call these over the daemon control connection; the kit core does the work.
// One CliSignIn and one OllamaSignIn instance live for the whole daemon process.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ErrorCodes, RpcError } from "../protocol/rpc.ts";
import { findNativeExecutable, nativeEnvironment } from "../adapters/native-cli.ts";
import { discoverAcpModels, type AcpDiscoveryResult } from "../adapters/acp-client.ts";
import { secretValue } from "../secrets/store.ts";
import { loadSettings } from "../storage/settings.ts";
import { rigwellHome } from "../storage/paths.ts";
import {
  refreshCatalog,
  type LocalCatalog,
} from "./core/local-discovery.ts";
import {
  CliSignIn,
  PROVIDER_LABEL,
  type CliAttempt,
  type CliProbeResult,
  type CliProvider,
  type CliStatusEntry,
} from "./core/cli-signin.ts";
import {
  OllamaSignIn,
  ollamaStatus,
  type OllamaSignInState,
  type OllamaStatusResult,
} from "./core/ollama.ts";
import { OllamaPull, type OllamaPullLike, type OllamaPullState } from "./core/ollama-pull.ts";
import {
  discoverModels,
  normalizeConnection,
  testConnection,
  type ConnectionTestResult,
} from "./core/connections.ts";

export type ModelSetupMethodsDeps = {
  catalog(force: boolean): Promise<LocalCatalog>;
  cli: Pick<CliSignIn, "status" | "start" | "poll" | "cancel">;
  ollamaSignIn: Pick<OllamaSignIn, "start" | "poll" | "cancel">;
  ollamaPull: OllamaPullLike;
  ollamaStatus(): Promise<OllamaStatusResult>;
  discover(connection: { baseUrl: string; apiKey?: string }): Promise<string[]>;
  test(connection: { baseUrl: string; modelId: string; apiKey?: string }): Promise<ConnectionTestResult>;
  /** Model ids a signed-in CLI offers. Read-only; no CLI is run for this. */
  cliModels(provider: CliProvider): string[];
  /** Ask a local ACP agent for its model ids and config options (spawns the agent briefly). */
  acpModels?(command: string[]): Promise<AcpDiscoveryResult>;
  secret(name: string): string | undefined;
  /** Saved `customModels` entries, to scope a stored key to its own connection. */
  savedCustomModels?(): Record<string, unknown>[];
};

/**
 * The `model = "..."` value from Codex's own config, or none. Codex always gets
 * an explicit `--model`, so the config's value is the only "default" there is.
 * Reads that one line with a regex and no other file; never throws.
 */
export function readCodexModel(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const dir = env.CODEX_HOME?.trim() || join(home, ".codex");
  let text: string;
  try {
    text = readFileSync(join(dir, "config.toml"), "utf8");
  } catch {
    return [];
  }
  // Only top-level keys count. `[profiles.x]` may set its own `model`, and that
  // is not the default Codex would use here.
  const topLevel = text.split(/^\s*\[/m)[0] ?? "";
  const found = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(topLevel)?.[1]?.trim();
  return found ? [found] : [];
}

/** The probe Rigwell already trusts before a native CLI turn: the signed-in subscription, not any key. */
export async function rigwellCliProbe(provider: CliProvider): Promise<CliProbeResult> {
  const backend = provider === "claude" ? "claude-cli" : "codex-cli";
  const bin = findNativeExecutable(backend);
  if (!bin) {
    return { signedIn: false, detail: `${PROVIDER_LABEL[provider]} was not found on this machine.` };
  }
  const args = provider === "claude" ? ["auth", "status", "--json"] : ["login", "status"];
  const run = await runStatus(bin, args);
  if (provider === "claude") {
    let state: { loggedIn?: boolean; authMethod?: string; email?: string; subscriptionType?: string } | undefined;
    try { state = JSON.parse(run.stdout) as typeof state; } catch { /* not JSON: signed out */ }
    if (!state?.loggedIn || state.authMethod !== "claude.ai") {
      return { signedIn: false, detail: "Signed out. Sign in and the app can use Claude Code again." };
    }
    const account = [state.email?.trim(), state.subscriptionType?.trim() ? `${state.subscriptionType.trim()} plan` : ""]
      .filter(Boolean)
      .join(" · ");
    return { signedIn: true, ...(account ? { account } : {}) };
  }
  if (/logged in.*chatgpt/is.test(run.stdout + run.stderr)) return { signedIn: true, account: "signed in" };
  return { signedIn: false, detail: "Codex is signed out. Sign in and the app can use Codex again." };
}

function runStatus(bin: string, args: string[], timeoutMs = 10_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: nativeEnvironment() });
    } catch {
      resolve({ stdout: "", stderr: "" });
      return;
    }
    let stdout = "", stderr = "", settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr });
    };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } finish(); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", finish);
    child.on("close", finish);
  });
}

const requireString = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new RpcError(ErrorCodes.INVALID_PARAMS, `${what} is required`);
  return v.trim();
};

const requireId = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "A sign-in attempt id is required");
  }
  return v;
};

const requireProvider = (v: unknown): CliProvider => {
  if (v !== "claude" && v !== "codex") throw new RpcError(ErrorCodes.INVALID_PARAMS, "provider must be claude or codex");
  return v;
};

/** The same URL shape the connection form saves, or null when it is not a URL. */
function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return new URL(value.trim()).toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

const KEYCHAIN_SECRET = "keychain:secret:";

/**
 * The key for discover/test: a stored secret by name, else one typed just now.
 * A stored secret is only sent back to the address saved with that same entry,
 * so this method cannot be used to post a key to a URL the operator never saved.
 * Never logged.
 */
function apiKeyFrom(p: Record<string, unknown>, deps: ModelSetupMethodsDeps): string | undefined {
  const name = typeof p.apiKeySecretName === "string" && p.apiKeySecretName.trim() ? p.apiKeySecretName.trim() : undefined;
  if (name) {
    const wanted = normalizeBaseUrl(p.baseUrl);
    const reference = `${KEYCHAIN_SECRET}${name}`;
    const saved = deps.savedCustomModels?.() ?? [];
    const allowed = wanted !== null && saved.some(
      (entry) => normalizeBaseUrl(entry.baseUrl) === wanted && entry.apiKey === reference,
    );
    if (!allowed) {
      throw new RpcError(
        ErrorCodes.INVALID_PARAMS,
        "That stored key belongs to a saved connection with a different address. Save the connection, or type the key.",
      );
    }
    const stored = deps.secret(name);
    if (stored === undefined) throw new RpcError(ErrorCodes.INVALID_PARAMS, `No stored secret named ${JSON.stringify(name)}`);
    return stored;
  }
  return typeof p.apiKey === "string" && p.apiKey ? p.apiKey : undefined;
}

/** The same URL rules as the kit's connection form: http(s), no credentials, no query, no fragment. */
function connectionInput(p: Record<string, unknown>, deps: ModelSetupMethodsDeps) {
  const baseUrl = requireString(p.baseUrl, "baseUrl");
  const apiKey = apiKeyFrom(p, deps);
  try {
    return normalizeConnection({ name: "Model setup", baseUrl, ...(apiKey ? { apiKey } : {}) });
  } catch (e) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, e instanceof Error ? e.message : "Invalid base URL");
  }
}

function ollamaPullInput(p: Record<string, unknown>): { baseUrl: string; model: string } {
  const baseUrl = requireString(p.baseUrl, "baseUrl");
  let normalized: string;
  try {
    normalized = normalizeConnection({ name: "Ollama", baseUrl }).baseUrl;
  } catch (e) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, e instanceof Error ? e.message : "Invalid baseUrl");
  }
  const model = requireString(p.model, "model");
  if (model.length > 300) throw new RpcError(ErrorCodes.INVALID_PARAMS, "model is too long");
  return { baseUrl: normalized, model };
}

/** ACP command argv from the settings editor (no shell expansion; every token non-empty). */
function acpCommandInput(p: Record<string, unknown>): string[] {
  const command = p.command;
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.length > 64 ||
    !command.every((c) => typeof c === "string" && c.trim().length > 0 && c.length <= 4096)
  ) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "command must be a non-empty array of non-empty strings");
  }
  return command as string[];
}

export function createModelSetupMethods(deps: ModelSetupMethodsDeps) {
  return async function handleModelSetupMethod(
    method: string,
    p: Record<string, unknown>,
  ): Promise<{ handled: false } | { handled: true; result: unknown }> {
    switch (method) {
      case "model_setup_catalog":
        return { handled: true, result: await deps.catalog(p.force === true) };
      case "model_setup_cli_status":
        return { handled: true, result: { providers: await deps.cli.status() } };
      case "model_setup_cli_start":
        return { handled: true, result: await deps.cli.start(requireProvider(p.provider)) };
      case "model_setup_cli_poll":
        return { handled: true, result: await deps.cli.poll(requireId(p.id)) };
      case "model_setup_cli_cancel":
        return { handled: true, result: await deps.cli.cancel(requireId(p.id)) };
      case "model_setup_ollama_status":
        return { handled: true, result: await deps.ollamaStatus() };
      case "model_setup_ollama_signin_start":
        return { handled: true, result: await deps.ollamaSignIn.start() };
      case "model_setup_ollama_signin_poll":
        return { handled: true, result: deps.ollamaSignIn.poll() };
      case "model_setup_ollama_signin_cancel":
        return { handled: true, result: deps.ollamaSignIn.cancel() };
      case "model_setup_ollama_pull_start": {
        const { baseUrl, model } = ollamaPullInput(p);
        return { handled: true, result: await deps.ollamaPull.start(baseUrl, model) };
      }
      case "model_setup_ollama_pull_poll":
        return { handled: true, result: deps.ollamaPull.poll(requireId(p.id)) };
      case "model_setup_ollama_pull_cancel":
        return { handled: true, result: deps.ollamaPull.cancel(requireId(p.id)) };
      case "model_setup_cli_models":
        return { handled: true, result: { models: deps.cliModels(requireProvider(p.provider)) } };
      case "model_setup_acp_models": {
        const command = acpCommandInput(p);
        if (!deps.acpModels) throw new RpcError(ErrorCodes.INTERNAL_ERROR, "ACP model discovery is not available");
        return { handled: true, result: await deps.acpModels(command) };
      }
      case "model_setup_discover": {
        const connection = connectionInput(p, deps);
        return { handled: true, result: { models: await deps.discover(connection) } };
      }
      case "model_setup_test": {
        const connection = connectionInput(p, deps);
        const modelId = requireString(p.modelId, "modelId");
        return { handled: true, result: await deps.test({ ...connection, modelId }) };
      }
      default:
        return { handled: false };
    }
  };
}

/* ── One sign-in runner per daemon process ─────────────────────────────── */
const cliSignIn = new CliSignIn({
  probe: rigwellCliProbe,
  appName: "Rigwell",
  // The probe and the sign-in must run the same program, or a probe can say
  // "signed in" about a CLI the sign-in never touched.
  findBinary: (provider) => {
    const bin = findNativeExecutable(provider === "claude" ? "claude-cli" : "codex-cli");
    return bin ? { ok: true, bin } : { ok: false, error: null };
  },
});
const ollamaSignIn = new OllamaSignIn();
const ollamaPull = new OllamaPull();

export const handleModelSetupMethod = createModelSetupMethods({
  catalog: (force) => refreshCatalog(force),
  cli: cliSignIn,
  ollamaSignIn,
  ollamaPull,
  ollamaStatus: () => ollamaStatus(),
  discover: (connection) => discoverModels(connection),
  test: (connection) => testConnection(connection),
  cliModels: (provider) => (provider === "claude" ? ["sonnet", "opus", "haiku"] : readCodexModel()),
  acpModels: (command) => discoverAcpModels(command, { env: nativeEnvironment(process.env) }),
  secret: (name) => secretValue(name),
  // User-level settings are what the Model setup page writes; project and folder
  // levels stay out of this check.
  savedCustomModels: () => loadSettings({ cwd: rigwellHome(), trusted: false }).settings.customModels ?? [],
});

export type { CliAttempt, CliProvider, CliStatusEntry, OllamaSignInState, OllamaPullState, OllamaStatusResult };
