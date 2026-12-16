// File primitives shared by automation memory and the project memory store.
// Paths are always relative to a caller-supplied root; absolute paths, traversal,
// and symlinked components are refused.
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const DEFAULT_MEMORY_FILE_BYTES = 1024 * 1024;

export interface MemoryFileEntry {
  path: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface MemoryFileContent {
  path: string;
  content: string;
  updatedAt: number;
}

export interface MemoryWriteResult {
  path: string;
  sizeBytes: number;
  updatedAt: number;
}

/** Atomic replace with owner-only permissions. The temporary name stays beside the target. */
export function atomicWrite(file: string, data: string) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Refuses paths that are not plain relative paths inside `root`. */
export function resolveMemoryPathInRoot(root: string, relPath: string): { absPath: string; relPath: string } {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw new Error("Invalid memory path: path is required");
  }
  if (relPath.includes("\0")) {
    throw new Error("Invalid memory path: null byte is not allowed");
  }
  const normalizedInput = relPath.replace(/\\/g, "/").trim();
  if (
    normalizedInput.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    isAbsolute(relPath)
  ) {
    throw new Error(`Invalid memory path "${relPath}": absolute paths are not allowed`);
  }
  const segments = normalizedInput.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new Error("Invalid memory path: path is required");
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new Error(`Invalid memory path "${relPath}": path traversal is not allowed`);
    }
    const lower = seg.toLowerCase();
    if (lower === ".locks" || lower === ".trash") {
      throw new Error(`Invalid memory path "${relPath}": that folder is managed by Rigwell`);
    }
  }

  const absPath = resolve(root, ...segments);
  const rel = relative(root, absPath);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Invalid memory path "${relPath}": escapes memory directory`);
  }

  if (existsSync(root)) {
    const realRoot = realpathSync(root);
    let cur = root;
    for (const seg of segments) {
      cur = join(cur, seg);
      if (!existsSync(cur)) break;
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`Invalid memory path "${relPath}": symlinks are not allowed`);
      }
      const realCur = realpathSync(cur);
      const realRel = relative(realRoot, realCur);
      if (realRel.startsWith("..") || isAbsolute(realRel)) {
        throw new Error(`Invalid memory path "${relPath}": escapes memory directory`);
      }
    }
  }

  return { absPath, relPath: segments.join("/") };
}

/** Lists regular files under `root`, skipping symlinks, managed folders, and `hiddenRoot` names. */
export function listMemoryFiles(
  root: string,
  opts: { hiddenRoot?: Set<string>; maxFiles?: number } = {},
): MemoryFileEntry[] {
  if (!existsSync(root)) return [];
  const entries: MemoryFileEntry[] = [];
  const maxFiles = opts.maxFiles ?? 2000;
  const walk = (dir: string, prefix: string) => {
    if (entries.length >= maxFiles) return;
    for (const name of readdirSync(dir).sort()) {
      if (entries.length >= maxFiles) return;
      const lower = name.toLowerCase();
      if (lower === ".locks" || lower === ".trash") continue;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        if (!prefix && (opts.hiddenRoot?.has(name) || opts.hiddenRoot?.has(lower))) continue;
        entries.push({ path: rel.split(sep).join("/"), sizeBytes: st.size, updatedAt: Math.floor(st.mtimeMs) });
      }
    }
  };
  walk(root, "");
  return entries;
}

export function readMemoryFile(root: string, relPath: string): MemoryFileContent {
  const { absPath, relPath: norm } = resolveMemoryPathInRoot(root, relPath);
  if (!existsSync(absPath)) throw new Error(`Memory file not found: ${norm}`);
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Memory file not found: ${norm}`);
  return { path: norm, content: readFileSync(absPath, "utf8"), updatedAt: Math.floor(st.mtimeMs) };
}

export function writeMemoryFile(
  root: string,
  relPath: string,
  content: string,
  opts: { maxBytes?: number } = {},
): MemoryWriteResult {
  const { absPath, relPath: norm } = resolveMemoryPathInRoot(root, relPath);
  const sizeBytes = Buffer.byteLength(content, "utf8");
  const maxBytes = opts.maxBytes ?? DEFAULT_MEMORY_FILE_BYTES;
  if (sizeBytes > maxBytes) {
    throw new Error(`Memory file "${norm}" exceeds the ${Math.floor(maxBytes / 1024)} KiB size limit (${sizeBytes} bytes)`);
  }
  mkdirSync(dirname(absPath), { recursive: true, mode: 0o700 });
  atomicWrite(absPath, content);
  const st = lstatSync(absPath);
  return { path: norm, sizeBytes: st.size, updatedAt: Math.floor(st.mtimeMs) };
}

export function deleteMemoryFile(root: string, relPath: string): { path: string; deleted: boolean } {
  const { absPath, relPath: norm } = resolveMemoryPathInRoot(root, relPath);
  if (!existsSync(absPath)) throw new Error(`Memory file not found: ${norm}`);
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Memory file not found: ${norm}`);
  rmSync(absPath);
  return { path: norm, deleted: true };
}

export interface MemoryTrashEntry {
  name: string;
  originalPath: string;
  trashedAt: string;
  bytes: number;
}

const TRASH_META_DIR = ".meta";

function trashMetaFile(trashRoot: string, name: string) {
  return join(trashRoot, TRASH_META_DIR, `${name}.json`);
}

function originalPathFromName(name: string): string {
  const stamped = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+)$/.exec(name);
  const flat = stamped?.[1] ?? name;
  return flat.replace(/__/g, "/");
}

/** Moves a note into `trashRoot`, keeping the original path in metadata for restore. */
export function trashMemoryFile(
  root: string,
  relPath: string,
  trashRoot: string,
): { path: string; trashedTo: string } {
  const { absPath, relPath: norm } = resolveMemoryPathInRoot(root, relPath);
  if (!existsSync(absPath)) throw new Error(`Memory file not found: ${norm}`);
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Memory file not found: ${norm}`);
  mkdirSync(trashRoot, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const flat = norm.replace(/\//g, "__");
  const name = `${stamp}-${flat}`;
  const target = join(trashRoot, name);
  renameSync(absPath, target);
  try {
    mkdirSync(join(trashRoot, TRASH_META_DIR), { recursive: true, mode: 0o700 });
    writeFileSync(trashMetaFile(trashRoot, name), JSON.stringify({ path: norm, trashedAt: new Date().toISOString() }), { mode: 0o600 });
  } catch { /* the file is still safely trashed; restore falls back to the name */ }
  return { path: norm, trashedTo: target };
}

export function listTrash(trashRoot: string): MemoryTrashEntry[] {
  if (!existsSync(trashRoot)) return [];
  const out: MemoryTrashEntry[] = [];
  for (const name of readdirSync(trashRoot)) {
    if (name === TRASH_META_DIR) continue;
    const full = join(trashRoot, name);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    let originalPath = originalPathFromName(name), trashedAt = "";
    try {
      const meta = JSON.parse(readFileSync(trashMetaFile(trashRoot, name), "utf8")) as { path?: unknown; trashedAt?: unknown };
      if (typeof meta.path === "string" && meta.path) originalPath = meta.path;
      if (typeof meta.trashedAt === "string") trashedAt = meta.trashedAt;
    } catch { /* legacy trash entry */ }
    out.push({ name, originalPath, trashedAt: trashedAt || new Date(st.mtimeMs).toISOString(), bytes: st.size });
  }
  return out.sort((a, b) => b.trashedAt.localeCompare(a.trashedAt) || a.name.localeCompare(b.name));
}

/** Restores one trashed file to its original relative path. Refuses to overwrite a live note. */
export function restoreMemoryFile(root: string, trashRoot: string, name: string): { path: string; restored: true } {
  if (!name || name.includes("/") || name.includes("\\") || name === "." || name === "..") throw new Error("Invalid trash entry");
  const source = join(trashRoot, name);
  let st;
  try { st = lstatSync(source); } catch { throw new Error(`Trash entry not found: ${name}`); }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Trash entry not found: ${name}`);
  let originalPath = originalPathFromName(name);
  try {
    const meta = JSON.parse(readFileSync(trashMetaFile(trashRoot, name), "utf8")) as { path?: unknown };
    if (typeof meta.path === "string" && meta.path) originalPath = meta.path;
  } catch { /* legacy entry */ }
  const { absPath, relPath } = resolveMemoryPathInRoot(root, originalPath);
  if (existsSync(absPath)) throw new Error(`Cannot restore ${relPath}: a note already exists there`);
  mkdirSync(dirname(absPath), { recursive: true, mode: 0o700 });
  renameSync(source, absPath);
  try { rmSync(trashMetaFile(trashRoot, name), { force: true }); } catch { /* metadata is optional */ }
  return { path: relPath, restored: true };
}

/** True when `file` is a regular file inside `root` and no component is a symlink. */
export function isMemoryFile(root: string, file: string): boolean {
  try {
    const rel = relative(root, file);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
    const st = statSync(file);
    return st.isFile();
  } catch {
    return false;
  }
}
