// Command-line and settings parsing for the OpenCode eval adapter.

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

export const ADAPTER_VERSION = "0.1.0";
export const OPENCODE_VERSION = "2.6.7";

export type PermissionRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

export type Profile = {
  providerID: string;
  baseURL: string;
  model: string;
  contextLimit: number;
  maxOutputTokens: number;
  permissions: PermissionRule[];
  dataDir?: string;
};

export type ExecArguments = {
  kind: "exec";
  cwd: string;
  modelID: string;
  settingsPath: string;
};

export type VersionArguments = { kind: "version" };

export type AdapterArguments = ExecArguments | VersionArguments;

const EFFORTS = new Set(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "dynamic"]);

export function parseArguments(argv: string[]): AdapterArguments {
  if (argv.length === 1 && argv[0] === "--version") return { kind: "version" };
  if (argv[0] !== "exec") throw new Error("Expected the exec command");
  let autonomy: string | undefined;
  let modelID: string | undefined;
  let cwd: string | undefined;
  let settingsPath: string | undefined;
  for (let index = 1; index < argv.length; index++) {
    const flag = argv[index]!;
    const value = argv[index + 1];
    if (flag === "--input-format" || flag === "--output-format") {
      if (value !== "stream-jsonrpc") throw new Error(flag + " must be stream-jsonrpc");
      index++;
      continue;
    }
    if (value === undefined || value.startsWith("--")) throw new Error("Missing value for " + flag);
    switch (flag) {
      case "--auto":
        autonomy = value;
        break;
      case "-m":
      case "--model":
        modelID = value;
        break;
      case "--cwd":
        cwd = value;
        break;
      case "--settings":
        settingsPath = value;
        break;
      default:
        throw new Error("Unsupported argument " + flag);
    }
    index++;
  }
  if (autonomy === undefined) throw new Error("Missing --auto autonomy level");
  if (autonomy !== "high") throw new Error("OpenCode eval runs require high autonomy, received " + autonomy);
  if (!modelID) throw new Error("Missing -m model id");
  if (!cwd) throw new Error("Missing --cwd working directory");
  if (!settingsPath) throw new Error("Missing --settings runtime settings file");
  const absoluteCwd = resolve(cwd);
  if (!isAbsolute(cwd) || !existsSync(absoluteCwd) || !statSync(absoluteCwd).isDirectory()) {
    throw new Error("The --cwd directory does not exist");
  }
  return { kind: "exec", cwd: absoluteCwd, modelID, settingsPath: resolve(settingsPath) };
}

export function parseEffort(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !EFFORTS.has(value)) throw new Error("Unsupported reasoning effort " + String(value));
  // Rigwell caps max at high before it sends a chat request; OpenCode must do the same.
  return value === "max" ? "high" : value;
}

export function initializeParameters(arguments_: ExecArguments, params: Record<string, unknown>) {
  if (params.modelId !== arguments_.modelID) throw new Error("Initialize model does not match the -m model");
  if (params.autonomyLevel !== "high") throw new Error("OpenCode eval runs require high autonomy");
  if (typeof params.cwd !== "string" || resolve(params.cwd) !== arguments_.cwd) {
    throw new Error("Initialize cwd does not match --cwd");
  }
  return { effort: parseEffort(params.reasoningEffort) };
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(name + " must be an object");
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(name + " must be a nonempty string");
  return value;
}

function integer(value: unknown, name: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) {
    throw new Error(name + " must be an integer of at least " + minimum);
  }
  return value;
}

function permissionRules(value: unknown): PermissionRule[] {
  if (value === undefined) return [{ action: "*", resource: "*", effect: "allow" }, { action: "artifact_publish", resource: "*", effect: "allow" }];
  if (!Array.isArray(value)) throw new Error("opencode.permissions must be an array");
  const rules: PermissionRule[] = value.map((entry, index) => {
    const rule = object(entry, "opencode.permissions[" + index + "]");
    const effect = rule.effect;
    if (effect !== "allow" && effect !== "deny" && effect !== "ask") throw new Error("Invalid permission effect at index " + index);
    return {
      action: stringValue(rule.action, "opencode.permissions[" + index + "].action"),
      resource: stringValue(rule.resource, "opencode.permissions[" + index + "].resource"),
      effect,
    };
  });
  if (!rules.length) throw new Error("opencode.permissions must not be empty");
  return rules;
}

export function loadProfile(settingsPath: string, modelID: string): Profile {
  if (!existsSync(settingsPath) || !statSync(settingsPath).isFile()) throw new Error("The --settings file does not exist");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(settingsPath, "utf8"));
  } catch {
    throw new Error("The --settings file is not valid JSON");
  }
  const settings = object(parsed, "runtime settings");
  const opencode = object(settings.opencode, "opencode settings");
  const modelMap = object(opencode.modelMap, "opencode.modelMap");
  const mapped = modelMap[modelID];
  const direct = opencode.model === modelID;
  if (typeof mapped !== "string" || !mapped.trim()) {
    if (!direct) throw new Error("No OpenCode model is mapped for the requested model id");
    if (typeof opencode.model !== "string" || !opencode.model.trim()) throw new Error("opencode.model must be a nonempty string");
  }
  const model = typeof mapped === "string" && mapped.trim() ? mapped : stringValue(opencode.model, "opencode.model");
  const providerID = opencode.providerID === undefined ? "ollama" : stringValue(opencode.providerID, "opencode.providerID");
  if (!/^[A-Za-z0-9._-]+$/.test(providerID)) throw new Error("opencode.providerID contains unsupported characters");
  const baseURL = stringValue(opencode.baseURL, "opencode.baseURL");
  let parsedURL: URL;
  try {
    parsedURL = new URL(baseURL);
  } catch {
    throw new Error("opencode.baseURL must be an http or https URL");
  }
  if (parsedURL.protocol !== "http:" && parsedURL.protocol !== "https:") throw new Error("opencode.baseURL must be an http or https URL");
  return {
    providerID,
    baseURL: baseURL.replace(/\/+$/, ""),
    model,
    contextLimit: integer(opencode.contextLimit, "opencode.contextLimit", 1024),
    maxOutputTokens: integer(opencode.maxOutputTokens, "opencode.maxOutputTokens", 1),
    permissions: permissionRules(opencode.permissions),
    ...(opencode.dataDir === undefined ? {} : { dataDir: stringValue(opencode.dataDir, "opencode.dataDir") }),
  };
}

export type OpenCodeConfig = Record<string, unknown>;

export function buildConfig(profile: Profile, effort: string | undefined): OpenCodeConfig {
  const body: Record<string, unknown> = { max_tokens: profile.maxOutputTokens };
  if (effort !== undefined) body.reasoning_effort = effort;
  return {
    providers: {
      [profile.providerID]: {
        name: profile.providerID,
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: profile.baseURL, provider: profile.providerID, apiKey: "eval" },
        models: {
          [profile.model]: {
            name: profile.model,
            limit: { context: profile.contextLimit, output: profile.maxOutputTokens },
            compatibility: { maxTokensField: "max_tokens" },
            capabilities: {
              tools: true,
              temperature: false,
              reasoning: { supported: true, toggle: true, ...(effort === undefined ? {} : { effort: [effort] }) },
            },
            body,
          },
        },
      },
    },
    permissions: profile.permissions,
    agents: {},
    mcp: {},
    // The SDK loads these built-ins even with an empty plugin list; remove them so the
    // reference starts with no skills, matching the candidate's clean profile.
    plugins: ["-opencode.skill", "-opencode.browser"],
    skills: [],
    instructions: [],
    websearch: false,
    formatter: false,
    lsp: false,
    warming: false,
    automations: false,
  };
}

export function modelReference(profile: Profile) {
  return { providerID: profile.providerID, id: profile.model };
}
