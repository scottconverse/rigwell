// Code-host connections share the normal credential store and registered OAuth clients.
import { lookupCredential, removeCredential, storeCredential } from "../storage/credentials.ts";
import { OP_PREFIX, lookupOnePasswordSecret } from "../storage/onepassword.ts";
import { loadSettings, type RigwellSettings } from "../storage/settings.ts";
import { ErrorCodes, RpcError } from "../protocol/rpc.ts";
import { parseOAuthProviders } from "./config.ts";
import { authManager, loadToken } from "./oauth.ts";

export type CodeProvider = "github" | "gitlab" | "bitbucket" | "azure-devops";
export type CodeProviderId = CodeProvider;

export interface CodeProviderMeta {
  id: CodeProvider;
  label: string;
  defaultHost: string;
  supportsCustomHost: boolean;
  hostPlaceholder?: string;
  tokenLabel: string;
}

export const CODE_PROVIDERS: readonly CodeProviderMeta[] = [
  { id: "github", label: "GitHub", defaultHost: "github.com", supportsCustomHost: false, tokenLabel: "Access token" },
  { id: "gitlab", label: "GitLab", defaultHost: "gitlab.com", supportsCustomHost: false, tokenLabel: "Access token" },
  {
    id: "bitbucket",
    label: "Bitbucket",
    defaultHost: "bitbucket.org",
    supportsCustomHost: true,
    hostPlaceholder: "bitbucket.org or https://bitbucket.company.com",
    tokenLabel: "App Password or Personal Access Token",
  },
  {
    id: "azure-devops",
    label: "Azure DevOps",
    defaultHost: "dev.azure.com",
    supportsCustomHost: true,
    hostPlaceholder: "dev.azure.com/org or https://devops.company.com/tfs",
    tokenLabel: "Personal Access Token (PAT)",
  },
] as const;

const providers: CodeProvider[] = CODE_PROVIDERS.map((p) => p.id);
const providerMetaMap = new Map<CodeProvider, CodeProviderMeta>(CODE_PROVIDERS.map((p) => [p.id, p]));

export function getCodeProviderMeta(provider: CodeProvider): CodeProviderMeta {
  const meta = providerMetaMap.get(provider);
  if (!meta) throw new RpcError(ErrorCodes.INVALID_PARAMS, "provider must be github, gitlab, bitbucket, or azure-devops");
  return meta;
}

const hostKey = (provider: CodeProvider) => `${provider}:host`;

export function codeProviderHost(provider: CodeProvider): string {
  const meta = getCodeProviderMeta(provider);
  return lookupCredential(hostKey(provider)) ?? meta.defaultHost;
}

const LOCALHOST_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Validates and normalizes an optional host/URL for a code provider. */
export function normalizeCodeProviderHost(provider: CodeProvider, rawHost?: string): string {
  const meta = getCodeProviderMeta(provider);
  if (rawHost === undefined || rawHost === null) return meta.defaultHost;
  if (typeof rawHost !== "string") throw new RpcError(ErrorCodes.INVALID_PARAMS, "host must be a string");
  const trimmed = rawHost.trim();
  if (!trimmed) return meta.defaultHost;
  if (/[\s\x00-\x1f\x7f]/.test(trimmed) || trimmed.length > 2048) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "Enter a valid host URL without whitespace");
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `Invalid ${meta.label} host URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `${meta.label} host must use https://`);
  }
  if (parsed.protocol === "http:" && !LOCALHOST_NAMES.has(parsed.hostname.toLowerCase())) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `${meta.label} host must use https://`);
  }
  if (parsed.username || parsed.password) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "Do not embed credentials in the host URL");
  }
  if (parsed.search || parsed.hash) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "Host URL must not include query parameters or fragments");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.startsWith(".") || hostname.endsWith(".") || hostname.includes("..")) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `Invalid ${meta.label} hostname`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const isDefault =
    hostname === meta.defaultHost &&
    !parsed.port &&
    parsed.protocol === "https:" &&
    cleanPath === "";
  if (isDefault) return meta.defaultHost;
  if (!meta.supportsCustomHost) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `${meta.label} does not support a custom host`);
  }
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

export interface CodeProviderDeps {
  fetch?: typeof fetch;
  /** Test seam, never accepted from protocol input. */
  apiRoot?: (provider: CodeProvider, host?: string) => string;
}

export interface CodeConnection {
  provider: CodeProvider;
  label?: string;
  host?: string;
  defaultHost?: string;
  supportsCustomHost?: boolean;
  connected: boolean;
  deviceLogin: boolean;
  source?: "token" | "oauth";
  account?: string;
  scopes?: string[];
  error?: string;
}

const config = (provider: CodeProvider, settings: RigwellSettings) => parseOAuthProviders(settings.oauthProviders).providers.get(provider);

/** Shared by PR creation and later code-host features; refresh OAuth before use. */
export async function codeProviderToken(provider: CodeProvider, settings: RigwellSettings = loadSettings({ cwd: process.cwd() }).settings): Promise<string | undefined> {
  const token = lookupCredential(provider);
  if (token) return token.startsWith(OP_PREFIX) ? lookupOnePasswordSecret(token) : token;
  const cfg = config(provider, settings);
  if (cfg && loadToken(provider)) return authManager().accessToken(cfg);
  return undefined;
}

function defaultApiRoot(provider: CodeProvider, host: string): string {
  if (provider === "github") return "https://api.github.com";
  if (provider === "gitlab") return "https://gitlab.com";
  if (provider === "bitbucket") {
    if (host === "bitbucket.org") return "https://api.bitbucket.org/2.0";
    const base = host.startsWith("http://") || host.startsWith("https://") ? host : `https://${host}`;
    return `${base.replace(/\/+$/, "")}/rest/api/1.0`;
  }
  // azure-devops
  if (host === "dev.azure.com") return "https://app.vssps.visualstudio.com";
  const base = host.startsWith("http://") || host.startsWith("https://") ? host : `https://${host}`;
  return base.replace(/\/+$/, "");
}

function authHeader(provider: CodeProvider, token: string, source: "token" | "oauth"): string {
  if (source === "token") {
    if (provider === "bitbucket" && token.includes(":")) {
      return `Basic ${Buffer.from(token).toString("base64")}`;
    }
    if (provider === "azure-devops") {
      return `Basic ${Buffer.from(`:${token}`).toString("base64")}`;
    }
  }
  return `Bearer ${token}`;
}

async function inspect(provider: CodeProvider, token: string, source: "token" | "oauth", deps: CodeProviderDeps, host?: string) {
  const effectiveHost = host ?? codeProviderHost(provider);
  const root = deps.apiRoot?.(provider, effectiveHost) ?? defaultApiRoot(provider, effectiveHost);
  const authorization = authHeader(provider, token, source);
  const get = async (route: string) => {
    try {
      return await (deps.fetch ?? fetch)(root + route, {
        headers: { Authorization: authorization, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
    } catch {
      throw new Error(`Could not reach ${provider}`);
    }
  };

  let route: string;
  if (provider === "github") route = "/user";
  else if (provider === "gitlab") route = "/api/v4/user";
  else if (provider === "bitbucket") route = "/user";
  else route = effectiveHost === "dev.azure.com" ? "/_apis/profile/profiles/me?api-version=7.1" : "/_apis/connectionData?api-version=7.1-preview";

  const response = await get(route);
  if (!response.ok) throw new Error(`${provider} account verification returned HTTP ${response.status}`);
  let user: any;
  try {
    user = await response.json();
  } catch {
    throw new Error(`${provider} returned an invalid account response`);
  }

  let account: unknown;
  if (provider === "github") {
    account = user.login;
  } else if (provider === "gitlab") {
    account = user.username;
  } else if (provider === "bitbucket") {
    account = user.username ?? user.nickname ?? user.slug ?? user.name ?? user.display_name ?? user.displayName ?? user.account_id;
  } else {
    account =
      user.authenticatedUser?.properties?.Account?.$value ??
      user.authenticatedUser?.providerDisplayName ??
      user.authenticatedUser?.customDisplayName ??
      user.emailAddress ??
      user.displayName ??
      user.publicAlias ??
      user.id;
  }

  if (typeof account !== "string" || !account) throw new Error(`${provider} did not identify the signed-in account`);

  let scopes: string[] | undefined;
  if (provider === "github" || provider === "bitbucket") {
    const header = response.headers.get("x-oauth-scopes");
    if (header !== null) scopes = header.split(",").map((s) => s.trim()).filter(Boolean);
  } else if (provider === "gitlab") {
    // PATs and OAuth tokens expose scope metadata at different endpoints.
    const meta = await get(source === "oauth" ? "/oauth/token/info" : "/api/v4/personal_access_tokens/self").catch(() => undefined);
    if (meta?.ok) {
      const body: any = await meta.json().catch(() => ({}));
      const values = body.scopes ?? body.scope;
      if (Array.isArray(values) && values.every((s) => typeof s === "string")) scopes = values;
    }
  } else {
    const header = response.headers.get("x-vss-token-scopes") ?? response.headers.get("x-oauth-scopes");
    if (header !== null) scopes = header.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return { account, ...(scopes === undefined ? {} : { scopes }) };
}

async function connection(provider: CodeProvider, settings: RigwellSettings, deps: CodeProviderDeps): Promise<CodeConnection> {
  const meta = getCodeProviderMeta(provider);
  const host = codeProviderHost(provider);
  const base = {
    provider,
    label: meta.label,
    host,
    defaultHost: meta.defaultHost,
    supportsCustomHost: meta.supportsCustomHost,
    deviceLogin: !!config(provider, settings)?.deviceAuthorizationEndpoint,
  };
  const source = lookupCredential(provider) ? "token" : loadToken(provider) ? "oauth" : undefined;
  if (!source) return { ...base, connected: false };
  try {
    const token = await codeProviderToken(provider, settings);
    if (!token) throw new Error(`Restore oauthProviders.${provider} to use the saved OAuth connection`);
    return { ...base, connected: true, source, ...(await inspect(provider, token, source, deps, host)) };
  } catch (error) {
    return { ...base, connected: false, source, error: (error as Error).message };
  }
}

export async function handleCodeProviderMethod(
  method: string,
  params: Record<string, unknown>,
  settings: () => RigwellSettings,
  deps: CodeProviderDeps = {},
): Promise<{ handled: false } | { handled: true; result: unknown }> {
  if (
    ![
      "code_provider_list",
      "code_providers_list",
      "code_provider_connect",
      "code_provider_disconnect",
      "code_provider_login_start",
      "code_provider_login_status",
      "code_provider_login_cancel",
    ].includes(method)
  ) {
    return { handled: false };
  }
  const ok = (result: unknown) => ({ handled: true as const, result });
  if (method === "code_provider_list" || method === "code_providers_list") {
    return ok({ connections: await Promise.all(providers.map((p) => connection(p, settings(), deps))) });
  }
  const provider = params.provider as CodeProvider;
  if (!providers.includes(provider)) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, "provider must be github, gitlab, bitbucket, or azure-devops");
  }
  const meta = getCodeProviderMeta(provider);
  if (method === "code_provider_disconnect") {
    authManager().logout(provider);
    removeCredential(provider);
    removeCredential(hostKey(provider));
    return ok({ disconnected: true });
  }
  if (method === "code_provider_connect") {
    if (typeof params.token !== "string" || !params.token.trim() || /\s/.test(params.token.trim()) || params.token.length > 16384) {
      throw new RpcError(ErrorCodes.INVALID_PARAMS, "Enter a nonempty token without whitespace");
    }
    const token = params.token.trim();
    const host = normalizeCodeProviderHost(provider, params.host as string | undefined);
    const identity = await inspect(provider, token, "token", deps, host);
    storeCredential(provider, token);
    if (host !== meta.defaultHost) storeCredential(hostKey(provider), host);
    else removeCredential(hostKey(provider));
    authManager().logout(provider);
    return ok({
      provider,
      label: meta.label,
      host,
      defaultHost: meta.defaultHost,
      supportsCustomHost: meta.supportsCustomHost,
      connected: true,
      source: "token",
      deviceLogin: !!config(provider, settings())?.deviceAuthorizationEndpoint,
      ...identity,
    });
  }
  const cfg = config(provider, settings());
  if (!cfg?.deviceAuthorizationEndpoint) {
    throw new RpcError(ErrorCodes.INVALID_PARAMS, `Configure oauthProviders.${provider} with Rigwell's registered client ID and device endpoints first (docs/auth.md)`);
  }
  if (method === "code_provider_login_start") return ok(await authManager().loginStart(cfg, "device"));
  const status = typeof params.loginId === "string" ? authManager().loginStatus(params.loginId) : undefined;
  if (!status || status.name !== provider) throw new RpcError(ErrorCodes.ENTITY_NOT_FOUND, "Unknown code-provider login");
  if (method === "code_provider_login_cancel") return ok({ cancelled: authManager().cancelLogin(status.loginId) });
  if (status.state !== "complete") return ok(status);
  const token = await authManager().accessToken(cfg);
  const host = codeProviderHost(provider);
  const identity = await inspect(provider, token, "oauth", deps, host);
  // A failed or cancelled sign-in must not discard a working token connection.
  removeCredential(provider);
  return ok({
    ...status,
    connection: {
      provider,
      label: meta.label,
      host,
      defaultHost: meta.defaultHost,
      supportsCustomHost: meta.supportsCustomHost,
      connected: true,
      deviceLogin: true,
      source: "oauth",
      ...identity,
    },
  });
}
