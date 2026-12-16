import { useEffect, useMemo, useState } from "react";
import { app } from "../lib/app-model.ts";
import { ConfirmDialog } from "./Dialogs.tsx";

type ScopeKind = "project" | "workstream" | "mission";
interface Scope { kind: ScopeKind; id: string; label: string; notes?: number; truncated?: boolean; updated?: string }
interface NoteEntry { path: string; title: string; summary: string; tags: string[]; status: string; confidence: string; updated: string; sizeBytes: number; sourcesChanged: boolean }
interface NoteHit { path: string; title: string; snippet: string; score: number; updated: string; status: string }
interface NoteDetail { path: string; title: string; meta: Record<string, unknown>; content: string; sha256: string; bytes: number; updated: string; sourcesChanged: boolean; sourcesMissing: string[] }
interface AuditIssue { kind: string; severity: string; message: string }
interface AuditEntry { path: string; title: string; sha256: string; issues: AuditIssue[]; suggestedAction: string }
interface TrashEntry { name: string; originalPath: string; trashedAt: string; bytes: number }

export function Memory() {
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [selected, setSelected] = useState("");
  const [notes, setNotes] = useState<NoteEntry[]>([]);
  const [hits, setHits] = useState<NoteHit[] | null>(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("lexical");
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [trash, setTrash] = useState<TrashEntry[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<NoteDetail | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const scope = useMemo(() => scopes.find((s) => `${s.kind}/${s.id}` === selected), [scopes, selected]);
  const params = (s: Scope | undefined) => s ? { scopeKind: s.kind, scopeId: s.id } : undefined;

  const run = async (action: () => Promise<void>) => {
    setError("");
    try { await action(); } catch (e) { setError((e as Error).message); }
  };

  const loadList = async (s: Scope | undefined) => {
    if (!s) return;
    const r = await app.request("memory_list", { ...params(s), limit: 200 });
    setNotes(r.notes ?? []);
    setHits(null);
  };

  useEffect(() => {
    void run(async () => {
      const r = await app.request("memory_scopes");
      const list: Scope[] = r.scopes ?? [];
      setScopes(list);
      if (list.length) {
        const first = list[0]!;
        setSelected(`${first.kind}/${first.id}`);
        await loadList(first);
      }
    });
  }, []);

  const choose = (value: string) => {
    setSelected(value);
    setDetail(null);
    setAudit(null);
    setTrash(null);
    setHits(null);
    setQuery("");
    const next = scopes.find((s) => `${s.kind}/${s.id}` === value);
    void run(async () => { await loadList(next); });
  };

  const search = () => {
    if (!scope) return;
    if (!query.trim()) { void run(async () => { await loadList(scope); }); return; }
    void run(async () => {
      const r = await app.request("memory_search", { ...params(scope), query: query.trim(), mode, limit: 50 });
      setHits(r.hits ?? []);
      setDetail(null);
    });
  };

  const open = (path: string) => {
    if (!scope) return;
    void run(async () => {
      const r = await app.request("memory_read", { ...params(scope), path });
      setDetail(r as NoteDetail);
      setStatus(`Read ${path}`);
    });
  };

  const showAudit = () => {
    if (!scope) return;
    void run(async () => {
      const r = await app.request("memory_audit", params(scope));
      setAudit(r.entries ?? []);
      setStatus(`Audited ${r.scanned ?? 0} notes`);
    });
  };

  const showTrash = () => {
    if (!scope) return;
    void run(async () => {
      const r = await app.request("memory_trash", params(scope));
      setTrash(r.entries ?? []);
      setStatus(`Trash has ${(r.entries ?? []).length} entries`);
    });
  };

  const remove = (note: NoteDetail) => {
    if (!scope) return;
    setConfirmDelete(null);
    void run(async () => {
      await app.request("memory_delete", { ...params(scope), path: note.path, expectedSha256: note.sha256 });
      setDetail(null);
      setStatus(`Moved ${note.path} to trash`);
      await loadList(scope);
      const r = await app.request("memory_scopes");
      setScopes(r.scopes ?? []);
    });
  };

  const restore = (entry: TrashEntry) => {
    if (!scope) return;
    void run(async () => {
      await app.request("memory_restore", { ...params(scope), name: entry.name });
      setStatus(`Restored ${entry.originalPath}`);
      const r = await app.request("memory_trash", params(scope));
      setTrash(r.entries ?? []);
      await loadList(scope);
    });
  };

  return <div className="page" aria-label="Memory page">
    <h1>Memory</h1>
    <p>Browse project, workstream, and mission memory notes. Notes are reference data; verify sources before relying on them. Deletes move notes to trash and can be restored.</p>
    {error && <div role="alert" className="banner error">{error}</div>}
    {status && <div className="muted small" role="status">{status}</div>}
    <div className="row">
      <label>Scope
        <select aria-label="Memory scope" value={selected} onChange={(e) => choose(e.target.value)}>
          {!scopes.length && <option value="">No memory scopes</option>}
          {scopes.map((s) => <option key={`${s.kind}/${s.id}`} value={`${s.kind}/${s.id}`}>{s.kind}: {s.label} ({s.notes ?? 0})</option>)}
        </select>
      </label>
      <button disabled={!scope} onClick={showAudit}>Audit notes</button>
      <button disabled={!scope} onClick={showTrash}>Trash</button>
    </div>
    <div className="row">
      <input aria-label="Search memory" placeholder="Search memory" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") search(); }} />
      <select aria-label="Search mode" value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="lexical">Lexical</option>
        <option value="semantic">Semantic</option>
        <option value="hybrid">Hybrid</option>
      </select>
      <button disabled={!scope} onClick={search}>Search</button>
      <button disabled={!scope} onClick={() => void run(async () => { await loadList(scope); })}>Refresh</button>
    </div>

    {detail && <section className="card" aria-label="Memory note">
      <div className="row"><h2>{detail.title}</h2><button onClick={() => setDetail(null)}>Close</button></div>
      <p className="muted small">{detail.path} · {detail.bytes} bytes · sha256 {detail.sha256.slice(0, 12)} · updated {detail.updated}</p>
      {detail.sourcesChanged && <div className="banner warning">A source changed after this note was updated. Verify the note before relying on it.</div>}
      {detail.sourcesMissing.length > 0 && <div className="banner warning">Missing source: {detail.sourcesMissing.join(", ")}</div>}
      <pre className="pre">{detail.content}</pre>
      <div className="row">
        <button disabled={!scope} onClick={() => setConfirmDelete(detail)}>Delete note</button>
      </div>
    </section>}

    {audit !== null && <section className="card" aria-label="Memory audit">
      <div className="row"><h2>Audit</h2><button onClick={() => setAudit(null)}>Close</button></div>
      {!audit.length ? <p>No audit findings.</p> : audit.map((entry) => <article key={entry.path}>
        <h3>{entry.path}</h3>
        <p className="muted small">sha256 {entry.sha256.slice(0, 12)}</p>
        <ul>{entry.issues.map((issue, i) => <li key={i}>{issue.severity}: {issue.message}</li>)}</ul>
        <p className="muted small">{entry.suggestedAction}</p>
        <button onClick={() => open(entry.path)}>Read note</button>
      </article>)}
    </section>}

    {trash !== null && <section className="card" aria-label="Memory trash">
      <div className="row"><h2>Trash</h2><button onClick={() => setTrash(null)}>Close</button></div>
      {!trash.length ? <p>Trash is empty.</p> : trash.map((entry) => <article key={entry.name}>
        <h3>{entry.originalPath}</h3>
        <p className="muted small">{entry.bytes} bytes · {entry.trashedAt}</p>
        <button disabled={!scope} onClick={() => restore(entry)}>Restore</button>
      </article>)}
    </section>}

    <h2>{hits ? `Search results (${hits.length})` : `Notes (${notes.length})`}</h2>
    {hits !== null && !hits.length && <p>No matches.</p>}
    {hits !== null ? hits.map((hit) => <article className="card" key={hit.path}>
      <button onClick={() => open(hit.path)}>{hit.path}</button>
      <p>{hit.title}</p>
      <p className="muted small">{hit.status} · updated {hit.updated} · score {hit.score.toFixed(3)}</p>
      <p className="muted small">{hit.snippet}</p>
    </article>) : notes.map((note) => <article className="card" key={note.path}>
      <button onClick={() => open(note.path)}>{note.path}</button>
      <p>{note.title}</p>
      <p className="muted small">{note.status} · {note.confidence} · updated {note.updated}{note.sourcesChanged ? " · source changed" : ""}</p>
      {note.tags.length > 0 && <p className="muted small">{note.tags.join(", ")}</p>}
      {note.summary && <p className="muted small">{note.summary}</p>}
    </article>)}
    {!notes.length && hits === null && <p>No notes in this scope.</p>}
    {!scopes.length && <p>No memory scopes yet. Create a project memory note or enable agent memory in a trusted project.</p>}
    {confirmDelete && <ConfirmDialog title="Move note to trash?" action="Move to trash" body={`${confirmDelete.path} will be moved to trash and can be restored.`} onCancel={() => setConfirmDelete(null)} onConfirm={() => remove(confirmDelete)} />}
  </div>;
}
