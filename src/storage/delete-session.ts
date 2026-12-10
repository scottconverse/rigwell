// Permanently removes one session's files from this computer (delete_session). Everything it deletes must sit
// inside Rigwell's own data folder: the session folder under sessions/, its rewind manifest under snapshots/
// and its script result log under artifacts/. The user's working folder, git worktrees and shared snapshot
// content (keyed by hash, not by session) are never touched.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { rigwellHome, sessionsDir, validateSessionId } from "./paths.ts";
import type { SessionFiles } from "./transcript.ts";
import { loadIndex, saveIndex, snapshotsDir } from "../snapshots/store.ts";
import { deleteSessionFromIndex } from "./session-index.ts";

/** True when `target` is strictly inside `root` (the root itself and siblings are refused). */
function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function remove(pathname: string, root: string): void {
  if (!isInside(root, pathname)) throw new Error(`Refusing to delete a path outside ${root}: ${pathname}`);
  rmSync(pathname, { recursive: true, force: true });
}

/** Deletes the transcript, settings and lock files, the rewind manifest, its index entries and the script log. */
export function deleteSessionFiles(files: SessionFiles): void {
  const id = validateSessionId(files.id);
  const dirRoot = sessionsDir();
  if (!isInside(dirRoot, files.dir)) throw new Error(`Session folder is outside ${dirRoot}: ${files.dir}`);

  let names: string[] = [];
  try { names = readdirSync(files.dir); } catch { /* already gone */ }
  for (const name of names) {
    // `${id}.jsonl`, `${id}.settings.json`, `${id}.jsonl.events.lock` and any other sidecar for this id.
    if (name !== `${id}.jsonl` && name !== `${id}.settings.json` && !name.startsWith(`${id}.`)) continue;
    const file = path.join(files.dir, name);
    try { if (statSync(file).isDirectory()) continue; } catch { continue; }
    remove(file, dirRoot);
  }

  // Rewind snapshots: the manifest is per session. Content files are shared by hash, so they stay.
  const manifests = path.join(snapshotsDir(), "manifests");
  const manifest = path.join(manifests, `${id}.snapshots.json`);
  if (existsSync(manifest)) remove(manifest, manifests);
  const index = loadIndex();
  const before = index.boundaryQueue.length;
  index.boundaryQueue = index.boundaryQueue.filter((entry) => entry.sessionId !== id);
  if (index.boundaryQueue.length !== before) saveIndex(index);

  // Script result log (results.search / results.get).
  const logs = path.join(rigwellHome(), "artifacts", "scripts");
  const log = path.join(logs, id);
  if (existsSync(log)) remove(log, logs);

  // The search index keeps copies of the text; the dialog says the history leaves this computer too.
  deleteSessionFromIndex(id);
}
