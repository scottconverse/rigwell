import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  CODE_PROVIDERS,
  codeProviderHost,
  codeProviderToken,
  handleCodeProviderMethod,
  normalizeCodeProviderHost,
  type CodeProviderDeps,
} from "../../src/auth/code-providers.ts";
import { AuthManager, setAuthManager } from "../../src/auth/oauth.ts";
import { CredentialStore, FileBackend, lookupCredential, setCredentialStore } from "../../src/storage/credentials.ts";
import { tmpEnv } from "../storage/helpers.ts";

let env: ReturnType<typeof tmpEnv>;
let settings: any;
let deps: CodeProviderDeps;
let requests: { path: string; search: string; auth: string | null }[];
let apiRootCalls: { provider: string; host?: string }[];
let server: ReturnType<typeof Bun.serve>;

beforeEach(() => {
  env = tmpEnv();
  setCredentialStore(new CredentialStore([new FileBackend()]));
  setAuthManager(new AuthManager({ intervalUnitMs: 10 }));
  settings = { oauthProviders: {} };
  requests = [];
  apiRootCalls = [];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization");
      requests.push({ path: url.pathname, search: url.search, auth });

      if (auth === "Bearer rejected" || auth === `Basic ${Buffer.from(":rejected").toString("base64")}`) {
        return new Response("unauthorized", { status: 401 });
      }
      // Bitbucket Cloud & Data Center
      if (url.pathname === "/user") {
        if (auth?.startsWith("Basic ")) {
          return Response.json({ username: "bb-app-user" }, { headers: { "x-oauth-scopes": "repository:write, pullrequest" } });
        }
        return Response.json({ slug: "bb-dc-user", displayName: "Bitbucket DC User" });
      }
      // Azure DevOps Services (default host)
      if (url.pathname === "/_apis/profile/profiles/me") {
        return Response.json(
          { emailAddress: "dev@contoso.com", displayName: "Contoso Dev" },
          { headers: { "x-vss-token-scopes": "vso.code_write, vso.pullrequest" } },
        );
      }
      // Azure DevOps org / Server (custom host)
      if (url.pathname === "/_apis/connectionData") {
        return Response.json({
          authenticatedUser: {
            providerDisplayName: "Azure Server Admin",
            properties: { Account: { $value: "admin@onprem.local" } },
          },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  deps = {
    apiRoot: (provider, host) => {
      apiRootCalls.push({ provider, host });
      return `http://127.0.0.1:${server.port}`;
    },
  };
});

afterEach(() => {
  server.stop(true);
  setAuthManager(undefined);
  setCredentialStore(undefined);
  env.cleanup();
});

const call = async (method: string, params: Record<string, unknown> = {}) => {
  const r = await handleCodeProviderMethod(method, params, () => settings, deps);
  if (!r.handled) throw new Error(`unhandled: ${method}`);
  return r.result as any;
};

test("provider registry exposes github, gitlab, bitbucket, and azure-devops", async () => {
  expect(CODE_PROVIDERS.map((p) => p.id)).toEqual(["github", "gitlab", "bitbucket", "azure-devops"]);
  const listed = await call("code_provider_list");
  expect(listed.connections.map((c: any) => c.provider)).toEqual(["github", "gitlab", "bitbucket", "azure-devops"]);
  expect(listed.connections[2]).toMatchObject({ provider: "bitbucket", defaultHost: "bitbucket.org", host: "bitbucket.org", supportsCustomHost: true, connected: false });
  expect(listed.connections[3]).toMatchObject({ provider: "azure-devops", defaultHost: "dev.azure.com", host: "dev.azure.com", supportsCustomHost: true, connected: false });

  // Plural alias code_providers_list also works
  const plural = await call("code_providers_list");
  expect(plural.connections.length).toBe(4);
});

test("Bitbucket Cloud & Data Center connect, list, persist host, and disconnect cleanly", async () => {
  // Connect Bitbucket Cloud with App Password (Basic auth)
  const cloud = await call("code_provider_connect", { provider: "bitbucket", token: "bbuser:app-secret-123" });
  expect(cloud).toMatchObject({
    provider: "bitbucket",
    connected: true,
    host: "bitbucket.org",
    account: "bb-app-user",
    scopes: ["repository:write", "pullrequest"],
    source: "token",
  });
  expect(requests.at(-1)?.auth).toBe(`Basic ${Buffer.from("bbuser:app-secret-123").toString("base64")}`);
  expect(await codeProviderToken("bitbucket", settings)).toBe("bbuser:app-secret-123");
  expect(codeProviderHost("bitbucket")).toBe("bitbucket.org");

  // Connect self-hosted Bitbucket Data Center with PAT (Bearer auth)
  const dc = await call("code_provider_connect", {
    provider: "bitbucket",
    host: "bitbucket.company.com/scm/",
    token: "bbdc-pat-xyz",
  });
  expect(dc).toMatchObject({
    provider: "bitbucket",
    connected: true,
    host: "https://bitbucket.company.com/scm",
    account: "bb-dc-user",
    source: "token",
  });
  expect(requests.at(-1)?.auth).toBe("Bearer bbdc-pat-xyz");
  expect(codeProviderHost("bitbucket")).toBe("https://bitbucket.company.com/scm");

  const list = await call("code_provider_list");
  expect(JSON.stringify(list)).not.toContain("bbdc-pat-xyz");
  expect(list.connections[2]).toMatchObject({
    provider: "bitbucket",
    connected: true,
    host: "https://bitbucket.company.com/scm",
    account: "bb-dc-user",
  });

  // Disconnect clears token and custom host
  await call("code_provider_disconnect", { provider: "bitbucket" });
  expect(lookupCredential("bitbucket")).toBeUndefined();
  expect(codeProviderHost("bitbucket")).toBe("bitbucket.org");
});

test("Azure DevOps Services & Server connect, list, and disconnect cleanly", async () => {
  // Connect Azure DevOps Services (default host dev.azure.com)
  const svc = await call("code_provider_connect", { provider: "azure-devops", token: "ado-pat-secret" });
  expect(svc).toMatchObject({
    provider: "azure-devops",
    connected: true,
    host: "dev.azure.com",
    account: "dev@contoso.com",
    scopes: ["vso.code_write", "vso.pullrequest"],
    source: "token",
  });
  expect(requests.at(-1)?.path).toBe("/_apis/profile/profiles/me");
  expect(requests.at(-1)?.auth).toBe(`Basic ${Buffer.from(":ado-pat-secret").toString("base64")}`);

  // Failed token replacement preserves existing valid token
  const err = await call("code_provider_connect", { provider: "azure-devops", token: "rejected" }).then(() => null, (e) => e);
  expect(err.message).toContain("401");
  expect(lookupCredential("azure-devops")).toBe("ado-pat-secret");

  // Connect custom Azure DevOps Server / org URL
  const srv = await call("code_provider_connect", {
    provider: "azure-devops",
    host: "https://devops.company.com/tfs/",
    token: "ado-server-pat",
  });
  expect(srv).toMatchObject({
    provider: "azure-devops",
    connected: true,
    host: "https://devops.company.com/tfs",
    account: "admin@onprem.local",
    source: "token",
  });
  expect(requests.at(-1)?.path).toBe("/_apis/connectionData");
  expect(codeProviderHost("azure-devops")).toBe("https://devops.company.com/tfs");

  const list = await call("code_provider_list");
  expect(JSON.stringify(list)).not.toContain("ado-server-pat");
  expect(list.connections[3]).toMatchObject({
    provider: "azure-devops",
    connected: true,
    host: "https://devops.company.com/tfs",
    account: "admin@onprem.local",
  });

  await call("code_provider_disconnect", { provider: "azure-devops" });
  expect(lookupCredential("azure-devops")).toBeUndefined();
  expect(codeProviderHost("azure-devops")).toBe("dev.azure.com");
});

test("self-hosted host validation normalizes valid hosts and rejects unsafe/invalid hosts", async () => {
  expect(normalizeCodeProviderHost("bitbucket")).toBe("bitbucket.org");
  expect(normalizeCodeProviderHost("bitbucket", "https://bitbucket.org/")).toBe("bitbucket.org");
  expect(normalizeCodeProviderHost("bitbucket", "bitbucket.internal.example.com")).toBe("https://bitbucket.internal.example.com");
  expect(normalizeCodeProviderHost("azure-devops")).toBe("dev.azure.com");
  expect(normalizeCodeProviderHost("azure-devops", "dev.azure.com/my-org/")).toBe("https://dev.azure.com/my-org");
  expect(normalizeCodeProviderHost("azure-devops", "http://127.0.0.1:8080/tfs")).toBe("http://127.0.0.1:8080/tfs");

  // Rejects insecure http:// for non-localhost
  expect(() => normalizeCodeProviderHost("bitbucket", "http://bitbucket.company.com")).toThrow("https://");
  expect(() => normalizeCodeProviderHost("azure-devops", "http://devops.company.com")).toThrow("https://");

  // Rejects non-http schemes, embedded credentials, query/hash, whitespace
  expect(() => normalizeCodeProviderHost("bitbucket", "ftp://bitbucket.company.com")).toThrow("https://");
  expect(() => normalizeCodeProviderHost("bitbucket", "https://user:pass@bitbucket.company.com")).toThrow("credentials");
  expect(() => normalizeCodeProviderHost("azure-devops", "https://dev.azure.com/org?foo=bar")).toThrow("query");
  expect(() => normalizeCodeProviderHost("bitbucket", "https://bitbucket.company.com/foo bar")).toThrow("whitespace");

  // Rejects custom host for GitHub/GitLab
  expect(() => normalizeCodeProviderHost("github", "https://ghe.company.com")).toThrow("does not support a custom host");
  expect(() => normalizeCodeProviderHost("gitlab", "https://gitlab.company.com")).toThrow("does not support a custom host");

  // RPC connect rejects invalid host with INVALID_PARAMS (-32602)
  const rpcErr = await call("code_provider_connect", {
    provider: "bitbucket",
    host: "http://insecure.example.com",
    token: "valid-token",
  }).then(() => null, (e) => e);
  expect(rpcErr.code).toBe(-32602);
});
