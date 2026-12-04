import { useCallback, useEffect, useState } from "react";
import { app } from "../lib/app-model.ts";
import { bridge } from "../lib/rpc.ts";
import type { CodeConnection, CodeProvider } from "../../../src/auth/code-providers.ts";
import type { LoginStatus } from "../../../src/auth/oauth.ts";

const PROVIDER_LABELS: Record<CodeProvider, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  "azure-devops": "Azure DevOps",
};

const HOST_PLACEHOLDERS: Partial<Record<CodeProvider, string>> = {
  bitbucket: "bitbucket.org or https://bitbucket.company.com",
  "azure-devops": "dev.azure.com/org or https://devops.company.com/tfs",
};

const TOKEN_PLACEHOLDERS: Record<CodeProvider, string> = {
  github: "Access token",
  gitlab: "Access token",
  bitbucket: "App Password or Personal Access Token",
  "azure-devops": "Personal Access Token (PAT)",
};

type Request = (method: string, params?: Record<string, unknown>) => Promise<any>;
export function CodeProviders({ request = defaultRequest }: { request?: Request } = {}) {
  const [rows, setRows] = useState<CodeConnection[]>([]), [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try { const result = await request("code_provider_list"); setRows(result.connections); setError(""); }
    catch (e) { setError((e as Error).message); }
  }, [request]);
  // The default request function is stable below; injected transports serve headless acceptance.
  useEffect(() => { void refresh(); }, [refresh]);
  return <><h2>Code providers</h2>
    <p className="muted small">Connect GitHub, GitLab, Bitbucket, or Azure DevOps for pull requests, review, triggers and sharing. Tokens stay in the daemon's credential store. Git pushes also need working Git authentication on this machine.</p>
    {error && <div role="alert" className="banner error">{error}</div>}
    {rows.map((row) => <Provider key={row.provider} row={row} request={request} refresh={refresh} />)}
  </>;
}

const defaultRequest: Request = (method, params) => app.request(method, params);

function Provider({ row, request, refresh }: { row: CodeConnection; request: Request; refresh(): Promise<void> }) {
  const label = row.label ?? PROVIDER_LABELS[row.provider] ?? row.provider;
  const supportsCustomHost = row.supportsCustomHost ?? (row.provider === "bitbucket" || row.provider === "azure-devops");
  const defaultHost = row.defaultHost ?? (row.provider === "bitbucket" ? "bitbucket.org" : row.provider === "azure-devops" ? "dev.azure.com" : "");
  const [host, setHost] = useState(row.host ?? defaultHost);
  const [token, setToken] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<LoginStatus | null>(null);
  useEffect(() => {
    if (row.host) setHost(row.host);
  }, [row.host]);
  useEffect(() => {
    if (!login || login.state !== "pending") return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await request("code_provider_login_status", { provider: row.provider, loginId: login.loginId });
        if (stopped) return;
        if (status.state === "pending") timer = setTimeout(() => void poll(), 1000);
        else { setLogin(null); if (status.error) setError(status.error); await refresh(); }
      } catch (e) { if (!stopped) { setError((e as Error).message); setLogin(null); } }
    };
    timer = setTimeout(() => void poll(), 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [login, request, refresh, row.provider]);
  const run = async (action: () => Promise<void>) => {
    setError(""); setBusy(true);
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return <section aria-label={label} className="card">
    <h3>{label}</h3>
    <div role="status">{row.connected ? `Connected as ${row.account} (${row.source === "oauth" ? "OAuth" : "token"})` : "Disconnected"}</div>
    {supportsCustomHost && row.host && <div className="muted small">Host: {row.host}</div>}
    {row.connected && <p>Scopes: {row.scopes === undefined ? "Not reported by the provider; check token permissions at the provider." : row.scopes.length ? row.scopes.join(", ") : "No OAuth scopes reported."}</p>}
    {(error || row.error) && <div role="alert" className="banner error">{error || row.error}</div>}
    {supportsCustomHost && (
      <div className="dlg-row">
        <input
          type="text"
          aria-label={`${label} host`}
          value={host}
          autoComplete="off"
          onChange={(e) => setHost(e.target.value)}
          placeholder={HOST_PLACEHOLDERS[row.provider] ?? defaultHost}
          disabled={busy || !!login}
        />
      </div>
    )}
    <div className="dlg-row">
      <input type="password" aria-label={`${label} token`} value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} placeholder={TOKEN_PLACEHOLDERS[row.provider] ?? "Access token"} disabled={busy || !!login} />
      <button disabled={busy || !!login || !token.trim()} onClick={() => void run(async () => {
        const value = token;
        setToken("");
        const payload: Record<string, unknown> = { provider: row.provider, token: value };
        if (supportsCustomHost && host.trim()) payload.host = host.trim();
        await request("code_provider_connect", payload);
        await refresh();
      })}>{row.connected ? "Replace token" : "Connect token"}</button>
      <button disabled={busy || !!login || !row.deviceLogin} onClick={() => void run(async () => { setLogin(await request("code_provider_login_start", { provider: row.provider })); })}>Sign in with a code</button>
      {(row.connected || row.source) && <button disabled={busy || !!login} onClick={() => void run(async () => { await request("code_provider_disconnect", { provider: row.provider }); await refresh(); })}>Disconnect</button>}
    </div>
    {!row.deviceLogin && <p className="muted small">Device sign-in needs Rigwell's registered client ID in oauthProviders.{row.provider}. See docs/auth.md. You can connect with a token now.</p>}
    {login && <div role="status" aria-label={`${label} device sign-in`}>
      <p>Open <a href={login.verificationUriComplete ?? login.verificationUri} onClick={(e) => { e.preventDefault(); const url = login.verificationUriComplete ?? login.verificationUri; if (url) void bridge().shell.openExternal(url); }}>{login.verificationUri}</a> and enter <b>{login.userCode}</b>.</p>
      <button disabled={busy} onClick={() => void run(async () => { await request("code_provider_login_cancel", { provider: row.provider, loginId: login.loginId }); setLogin(null); await refresh(); })}>Cancel sign-in</button>
    </div>}
  </section>;
}
