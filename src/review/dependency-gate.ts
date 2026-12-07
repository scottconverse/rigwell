// Deterministic, zero-LLM Unrequested-Dependency Gate for PR Review Layers.
// Inspects added vs. removed manifest lines to distinguish newly introduced packages from version bumps.
import type { DiffLine } from "./local.ts";

export type DependencyEcosystem = "npm" | "cargo" | "python" | "go";

export interface AddedDependency {
  name: string;
  spec?: string;
  ecosystem: DependencyEcosystem;
  file: string;
}

export interface DependencyGateResult {
  added: AddedDependency[];
  files: string[];
}

export interface DependencyFileInput {
  path: string;
  binary?: boolean;
  lines?: DiffLine[];
}

const PKG_JSON_RE = /(^|\/)package\.json$/i;
const CARGO_TOML_RE = /(^|\/)Cargo\.toml$/i;
const PY_REQ_RE = /(^|\/)requirements[^/]*\.txt$/i;
const PYPROJECT_RE = /(^|\/)pyproject\.toml$/i;
const GO_MOD_RE = /(^|\/)go\.mod$/i;

const PKG_JSON_META_KEYS = new Set([
  "name", "version", "description", "main", "module", "type", "private", "license",
  "author", "homepage", "repository", "bugs", "scripts", "bin", "files", "exports",
  "imports", "workspaces", "engines", "os", "cpu", "keywords", "packageManager",
  "dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
  "overrides", "resolutions", "bundledDependencies",
]);

function extractPackageJsonDeps(lines: DiffLine[]): { added: Map<string, string>; removed: Set<string> } {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const depLineRe = /^\s*"(@?[a-zA-Z0-9._/-]+)"\s*:\s*"([^"]+)"/;
  for (const l of lines) {
    if (l.kind !== "added" && l.kind !== "removed") continue;
    const m = depLineRe.exec(l.text);
    if (!m) continue;
    const [, name, spec] = m;
    if (!name || !spec || PKG_JSON_META_KEYS.has(name)) continue;
    // Heuristic: dependency specs look like semver, ranges, workspace:, file:, git, url, or tags
    if (!/^[~^>=<*0-9]|^(workspace:|file:|link:|npm:|git\+|https?:|latest|next|canary|beta|alpha)/i.test(spec)) continue;
    if (l.kind === "added") added.set(name, spec);
    else removed.add(name);
  }
  return { added, removed };
}

function extractCargoTomlDeps(lines: DiffLine[]): { added: Map<string, string>; removed: Set<string> } {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const metaKeys = new Set(["name", "version", "edition", "authors", "license", "description", "repository", "homepage", "readme", "rust-version", "publish", "default-run", "resolver"]);
  const depLineRe = /^\s*([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)"|\{)/;
  for (const l of lines) {
    if (l.kind !== "added" && l.kind !== "removed") continue;
    if (/^\s*#/.test(l.text)) continue;
    const m = depLineRe.exec(l.text);
    if (!m) continue;
    const name = m[1];
    const spec = m[2] ?? m[3] ?? "*";
    if (!name || metaKeys.has(name)) continue;
    if (l.kind === "added") added.set(name, spec);
    else removed.add(name);
  }
  return { added, removed };
}

function extractRequirementsDeps(lines: DiffLine[]): { added: Map<string, string>; removed: Set<string> } {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const reqRe = /^\s*([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*([=<>!~]=?.*)?$/;
  for (const l of lines) {
    if (l.kind !== "added" && l.kind !== "removed") continue;
    const trimmed = l.text.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("-")) continue;
    const m = reqRe.exec(trimmed);
    if (!m) continue;
    const name = m[1]!.toLowerCase();
    const spec = (m[2] ?? "").trim() || undefined;
    if (l.kind === "added") added.set(name, spec ?? "*");
    else removed.add(name);
  }
  return { added, removed };
}

function extractPyprojectDeps(lines: DiffLine[]): { added: Map<string, string>; removed: Set<string> } {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const depStrRe = /^\s*"([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*([=<>!~][^"]*)?"\s*,?\s*$/;
  for (const l of lines) {
    if (l.kind !== "added" && l.kind !== "removed") continue;
    const m = depStrRe.exec(l.text);
    if (!m) continue;
    const name = m[1]!.toLowerCase();
    const spec = (m[2] ?? "").trim() || "*";
    if (l.kind === "added") added.set(name, spec);
    else removed.add(name);
  }
  return { added, removed };
}

function extractGoModDeps(lines: DiffLine[]): { added: Map<string, string>; removed: Set<string> } {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const goRe = /^\s*(?:require\s+)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^\s]+)\s+(v[^\s]+)/;
  for (const l of lines) {
    if (l.kind !== "added" && l.kind !== "removed") continue;
    const m = goRe.exec(l.text);
    if (!m) continue;
    const [, name, spec] = m;
    if (!name || !spec) continue;
    if (l.kind === "added") added.set(name, spec);
    else removed.add(name);
  }
  return { added, removed };
}

/** Detect newly added external dependencies across supported manifest files (ignoring version bumps and removals). */
export function detectAddedDependencies(files: DependencyFileInput[]): DependencyGateResult {
  const addedList: AddedDependency[] = [];
  const touchedFiles = new Set<string>();

  for (const file of files) {
    if (file.binary || !Array.isArray(file.lines) || file.lines.length === 0) continue;
    const norm = file.path.replace(/\\/g, "/");
    let ecosystem: DependencyEcosystem | null = null;
    let extracted: { added: Map<string, string>; removed: Set<string> } | null = null;

    if (PKG_JSON_RE.test(norm)) { ecosystem = "npm"; extracted = extractPackageJsonDeps(file.lines); }
    else if (CARGO_TOML_RE.test(norm)) { ecosystem = "cargo"; extracted = extractCargoTomlDeps(file.lines); }
    else if (PY_REQ_RE.test(norm)) { ecosystem = "python"; extracted = extractRequirementsDeps(file.lines); }
    else if (PYPROJECT_RE.test(norm)) { ecosystem = "python"; extracted = extractPyprojectDeps(file.lines); }
    else if (GO_MOD_RE.test(norm)) { ecosystem = "go"; extracted = extractGoModDeps(file.lines); }

    if (!ecosystem || !extracted) continue;
    for (const [name, spec] of extracted.added) {
      if (extracted.removed.has(name)) continue; // Version bump, not a newly introduced dependency
      addedList.push({ name, ...(spec && spec !== "*" ? { spec } : {}), ecosystem, file: file.path });
      touchedFiles.add(file.path);
    }
  }

  addedList.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
  return { added: addedList, files: [...touchedFiles].sort() };
}
