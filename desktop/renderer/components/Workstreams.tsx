import { useEffect, useRef, useState } from "react";
import type { AgentEntry, Workstream, WorkstreamEvent, WorkstreamMessage } from "../../../src/workstreams/store.ts";
import { workstreamMessageStatus } from "../../../src/workstreams/message-status.ts";
import { useApp } from "../lib/app-model.ts";
import { DaemonConn, RpcFailure, bridge } from "../lib/rpc.ts";
import { SessionController, type Prompt } from "../lib/session.ts";
import { Dialog } from "./Dialogs.tsx";
import { Prompts } from "./Prompts.tsx";
import { SharedFiles } from "./SharedFiles.tsx";
import { live } from "./SessionScreen.tsx";

interface Detail { workstream: Workstream; roster: AgentEntry[]; messages: WorkstreamMessage[]; events: WorkstreamEvent[]; pendingPrompts: (Omit<Prompt, "resolve"> & { agentId: string })[] }

export function Workstreams({ id, go, onOpenSplit }: { id?: string; go(route: string): void; onOpenSplit?: (sessionId: string) => void }) {
  const a = useApp(), conn = useRef<DaemonConn | undefined>(undefined);
  const [rows, setRows] = useState<(Workstream & { agentCount: number })[]>([]), [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState(""), [loaded, setLoaded] = useState(false);
  const [messageTo, setMessageTo] = useState<AgentEntry>(), [text, setText] = useState(""), [priority, setPriority] = useState("next");
  const [archive, setArchive] = useState<AgentEntry | "workstream">(), [cleanup, setCleanup] = useState(false);
  const [budget, setBudget] = useState(false), [limits, setLimits] = useState<string[]>(["", "", ""]);
  const [resuming, setResuming] = useState(false), [budgetError, setBudgetError] = useState(""), [budgetStatus, setBudgetStatus] = useState("");
  const pull = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (a.daemon.state !== "running") return;
    let dead = false, generation = 0;
    setDetail(undefined); setLoaded(false); setBudgetStatus("");
    (async () => {
      try {
        const c = await DaemonConn.open(); if (dead) { c.close(); return; } conn.current = c;
        const load = async () => {
          const g = ++generation;
          try {
            const r = await c.request(id ? "get_workstream" : "list_workstreams", id ? { id } : {});
            if (dead || g !== generation) return;
            if (id) setDetail(r); else setRows(r.workstreams);
            setError(""); setLoaded(true);
          } catch (e) { if (!dead && g === generation) { setError((e as Error).message); setLoaded(true); } }
        };
        pull.current = load;
        c.onNotification = (method, p) => { if (method === "session_notification" && String(p.notification?.type).startsWith("workstream_")) void load(); };
        c.onClose = () => { if (!dead) setError("Workstreams connection closed. Reopen this page to reconnect."); };
        await load();
      } catch (e) { if (!dead) setError((e as Error).message); }
    })();
    return () => { dead = true; generation++; conn.current?.close(); conn.current = undefined; };
  }, [id, a.daemon.state]);
  const act = async (method: string, params: Record<string, unknown> = {}) => {
    try { await conn.current!.request(method, { id, ...params }); await pull.current(); } catch (e) { setError((e as Error).message); }
  };
  const resumeBudget = async () => {
    if (resuming) return;
    setResuming(true); setBudgetError("");
    try {
      const budget = Object.fromEntries(["maxTokens", "maxCostUsd", "maxWallMinutes"].flatMap((key, i) => limits[i] === "" ? [] : [[key, Number(limits[i])]]));
      const response = await conn.current!.request<{ workstream: Workstream }>("resume_workstream", { id, budget });
      const resumed = response.workstream;
      setDetail((current) => current?.workstream.id === resumed.id ? { ...current, workstream: resumed } : current);
      setBudgetStatus("Budget saved. Workstream resumed.");
      setBudget(false);
      await pull.current();
    } catch (e) {
      const rejected = e instanceof RpcFailure && (e.data as { budgetSaved?: boolean } | undefined)?.budgetSaved === false;
      setBudgetError(rejected ? `${e.message}. Budget unchanged. Workstream is still paused.` : `${(e as Error).message}. Could not confirm the saved budget or workstream state.`);
      await pull.current();
    } finally {
      setResuming(false);
    }
  };
  const open = async (agent: { sessionId: string; cwd: string; name: string }, split = false) => {
    try {
      if (!live.has(agent.sessionId)) live.set(agent.sessionId, await SessionController.resume(agent.sessionId, agent.cwd, { title: agent.name }));
      if (split && onOpenSplit) onOpenSplit(agent.sessionId);
      else go(`/sessions/${agent.sessionId}`);
    }
    catch (e) { setError((e as Error).message); }
  };
  const w = detail?.workstream, archived = w?.state === "archived";
  const tokens = detail?.roster.reduce((n, r) => n + r.tokens, 0) ?? 0, cost = detail?.roster.reduce((n, r) => n + r.costUsd, 0) ?? 0;
  return <div className="page">
    <header className="page-head">{id && <button onClick={() => go("/workstreams")}>Back</button>}<h1>{w?.title ?? "Workstreams"}</h1><span className="spacer" />
      {w && <><span className="badge">{w.state}</span><button onClick={() => void open({ sessionId: w.leadSessionId, cwd: w.cwd, name: w.title })}>Open lead</button>
        {onOpenSplit && <button onClick={() => void open({ sessionId: w.leadSessionId, cwd: w.cwd, name: w.title }, true)}>Lead in split</button>}
        <button onClick={() => void bridge()?.openNewWindow?.(id ? `/workstreams/${id}` : "/workstreams")}>New window</button>
        <button disabled={archived} onClick={() => { setBudgetStatus(""); setBudgetError(""); if (w.state === "paused") { setLimits([w.budget?.maxTokens, w.budget?.maxCostUsd, w.budget?.maxWallMinutes].map((v) => v == null ? "" : String(v))); setBudget(true); } else void act("pause_workstream"); }}>{w.state === "paused" ? "Resume" : "Pause"}</button>
        <button disabled={archived} onClick={() => { setCleanup(false); setArchive("workstream"); }}>Archive workstream</button></>}
    </header>
    {budgetStatus && <p role="status">{budgetStatus}</p>}
    {error && <div className="banner error" role="alert">{error}</div>}
    {!id && <><p className="muted">Ask a lead session to propose a workstream. Review its plan before members start.</p><ul className="plain-list cards" aria-label="Workstreams">{rows.map((r) => <li key={r.id}><button className="card-row" onClick={() => go(`/workstreams/${r.id}`)}><strong>{r.title}</strong><span>{r.state}</span><span>{r.agentCount} agents</span><span>{r.goal}</span></button></li>)}</ul>{loaded && !rows.length && <p>No workstreams yet.</p>}</>}
    {detail && w && <>
      <p>{w.goal}</p><details><summary>Approved plan</summary><pre>{w.plan}</pre></details>
      {w.integration && <p className="small">Integration branch: {w.integration.branch} · validators: {w.integration.validators.length ? w.integration.validators.join(" | ") : "none"} · auto-merge: {w.integration.autoMerge ? "approved" : "off"}</p>}
      <p aria-label="Budget use">{tokens.toLocaleString()} tokens{w.budget?.maxTokens != null && ` / ${w.budget.maxTokens.toLocaleString()}`} · {detail.roster.some((r) => r.costKnown === false) ? "Cost unpriced" : `$${cost.toFixed(4)} estimated`}{w.budget?.maxCostUsd != null && ` / $${w.budget.maxCostUsd}`}{w.budget?.maxWallMinutes != null && ` · ${Math.floor((Date.now() - w.createdAt) / 60000)} / ${w.budget.maxWallMinutes} minutes`}</p>
      <h2>Agents</h2><ul className="plain-list cards" aria-label="Agents">{detail.roster.map((r) => <li className="pad" key={r.agentId}>
        <h3>{r.name} <span className="badge">{r.status}</span></h3><p>{r.role}</p><p className="muted small">{r.model} · {r.branch ?? "Shared directory"} · {r.tokens.toLocaleString()} tokens · {r.costKnown === false ? "Cost unpriced" : `$${r.costUsd.toFixed(4)} estimated`}</p><p>{r.lastSummary}</p>
        {r.writeFiles && <p className="small">{r.writeFiles.length ? `Approved write files: ${r.writeFiles.join(", ")}` : "Read-only assignment"}</p>}
        {(r.commands?.length || r.shell) && <p className="small">{r.commands?.length ? `Approved commands: ${r.commands.join(" | ")}` : ""}{r.commands?.length && r.shell ? " · " : ""}{r.shell ? "Full shell approved behind the permission gate" : ""}</p>}
        {(detail.events ?? []).filter((event) => event.type === "member_shell_denied" && event.agentId === r.agentId).slice(-1).map((event) =>
          <p className="small" key={event.id}>Command denied: {typeof event.command === "string" && event.command ? event.command : "outside the approved shell scope"}</p>)}
        {(detail.events ?? []).filter((event) => event.type === "member_write_denied" && event.agentId === r.agentId).slice(-1).map((event) =>
          <p className="small" key={event.id}>Write denied: {Array.isArray(event.paths) ? event.paths.join(", ") : "outside the approved assignment"}</p>)}
        <div className="row"><button onClick={() => void open(r)}>Open transcript</button>{onOpenSplit && <button onClick={() => void open(r, true)}>Open in split pane</button>}<button disabled={archived || r.status === "archived"} onClick={() => { setText(""); setMessageTo(r); }}>Message</button><button disabled={archived || r.status === "archived"} onClick={() => void act("workstream_interrupt", { agentId: r.agentId })}>Interrupt</button><button disabled={r.status === "archived"} onClick={() => { setCleanup(false); setArchive(r); }}>Archive</button></div>
      </li>)}</ul>
      {id && <SharedFiles conn={conn.current} id={id} refresh={detail} />}
      {!!detail.pendingPrompts.length && <section aria-label="Member prompts"><h2>Waiting for your answer</h2><Prompts prompts={detail.pendingPrompts.map((p) => ({ ...p, resolve() {} }))} onAnswer={(requestId, answer) => { const p = detail.pendingPrompts.find((p) => p.requestId === requestId)!; void act("workstream_answer_request", { agentId: p.agentId, requestId, answer }); }} /></section>}
      <h2>Messages</h2><ol aria-label="Message timeline">{detail.messages.map((m) => <li key={m.id}><strong>{detail.roster.find((r) => r.agentId === m.from)?.name ?? m.from} to {detail.roster.find((r) => r.agentId === m.to)?.name ?? m.to}</strong> <span className="muted small">{m.priority} · {workstreamMessageStatus(m)}</span><p className="pre-wrap">{m.text}</p></li>)}</ol>
      <p className="muted">Before merging member branches, ask the lead to use the built-in overlap-check skill. The lead can then use SyncAgent and, with auto-merge approved, MergeAgent to land members on the integration branch.</p>
    </>}
    {messageTo && <Dialog title={`Message ${messageTo.name}`} onClose={() => setMessageTo(undefined)}><form onSubmit={(e) => { e.preventDefault(); void act("workstream_send", { to: messageTo.agentId, message: text, priority }); setMessageTo(undefined); }}><textarea aria-label="Message" required value={text} onChange={(e) => setText(e.target.value)} /><label>Delivery<select aria-label="Delivery priority" value={priority} onChange={(e) => setPriority(e.target.value)}><option value="now">Now: interrupt current turn</option><option value="next">Next: steer at the next boundary</option><option value="later">Later: queue until idle</option></select></label><button type="submit" className="primary">Send</button></form></Dialog>}
    {archive && <Dialog title={`Archive ${archive === "workstream" ? w?.title : archive.name}?`} onClose={() => setArchive(undefined)}><p>History is retained. Members stop running.</p><label className="check"><input type="checkbox" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />Remove safe worktrees. Dirty work, local commits and open PRs are retained.</label><button className="danger" onClick={() => { const target = archive; setArchive(undefined); if (target === "workstream") void act("archive_workstream", { cleanupWorktrees: cleanup }); else void act("workstream_archive_agent", { agentId: target.agentId, cleanupWorktree: cleanup }); }}>Confirm archive</button></Dialog>}
    {budget && <Dialog title="Resume workstream" onClose={() => { if (!resuming) setBudget(false); }}>
      <p>Raise or clear a reached limit to resume. Blank means no limit.</p>
      {budgetError && <p role="alert">{budgetError}</p>}
      <form onSubmit={(e) => { e.preventDefault(); void resumeBudget(); }}>
        {["Token limit", "Estimated cost limit (USD)", "Wall time limit (minutes)"].map((label, i) => <label key={label}>{label}
          <input aria-label={label} type="number" min="0" step="any" disabled={resuming} value={limits[i]} onChange={(e) => setLimits((v) => v.map((n, j) => j === i ? e.target.value : n))} />
        </label>)}
        <button className="primary" disabled={resuming}>Resume</button>
      </form>
    </Dialog>}
  </div>;
}
