import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpEnv } from "../storage/helpers.ts";
import { resolveProjectIdentity } from "../../src/memory/project.ts";
import { childMemorySession, createMemorySession } from "../../src/memory/session.ts";
import { captureTurnMemory } from "../../src/memory/capture.ts";
import { exportMemoryBundle, importMemoryBundle } from "../../src/memory/share.ts";
import { listNotes, listTrashNotes, restoreTrashedNote } from "../../src/memory/store.ts";
import { workstreamMemoryScope } from "../../src/memory/scopes.ts";
import { memoryMethods } from "../../src/memory/methods.ts";
import type { MemorySession } from "../../src/memory/types.ts";
import type { PermissionContext, Tool, ToolContext } from "../../src/core/types.ts";
import { decide } from "../../src/permissions/gate.ts";
import { DEFAULT_COMMAND_LISTS } from "../../src/permissions/lists.ts";
import { COORDINATION_TOOLS } from "../../src/adapters/coordination-bridge.ts";
import { MODEL, makeStubSession, text } from "../agent/helpers.ts";
import { canonicalPath } from "../../src/worktree/git.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function repo(): { root: string; cleanup(): void; repo: string } {
  const env = tmpEnv();
  const root = env.root;
  const dir = join(root, "repo");
  mkdirSync(dir, { recursive: true });
  git(dir, "init");
  git(dir, "config", "user.email", "memory@example.invalid");
  git(dir, "config", "user.name", "Memory Test");
  writeFileSync(join(dir, "src.ts"), "export const value = 1;\n");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  return { root, repo: dir, cleanup: env.cleanup };
}

function tool(memory: MemorySession, name: string): Tool {
  const found = memory.tools({ readOnly: false, isChild: false }).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

function ctx(sessionId = "session-1"): ToolContext {
  return { cwd: process.cwd(), sessionId, readFiles: new Map(), signal: new AbortController().signal };
}

function permission(over: Partial<PermissionContext> = {}): PermissionContext {
  return { autonomy: "off", interactionMode: "auto", skipPermissions: false, lists: DEFAULT_COMMAND_LISTS, cwd: process.cwd(), ...over };
}

test("project identity is shared across worktrees and memory CRUD keeps an index", async () => {
  const env = repo();
  try {
    const main = resolveProjectIdentity(env.repo)!;
    const worktree = join(env.root, "wt");
    git(env.repo, "worktree", "add", "-b", "memory-worktree", worktree);
    const linked = resolveProjectIdentity(worktree)!;
    expect(linked.id).toBe(main.id);
    expect(linked.root).toBe(canonicalPath(env.repo));

    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    expect(memory.status()).toMatchObject({ projectId: main.id, notes: 0, indexChars: 0 });

    const written = await tool(memory, "MemoryWrite").run({
      path: "architecture/overview.md",
      content: "# Overview\n\nThe engine lives in src/index.ts.\n\nold value\n",
      tags: ["architecture"], sources: ["src/index.ts"], confidence: "high",
    }, ctx());
    expect(written.isError).toBeFalsy();
    const meta = JSON.parse(written.content);

    const blocks = memory.refresh();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("<project_memory");
    expect(blocks[0]).toContain("architecture/overview.md");
    expect(memory.status()).toMatchObject({ notes: 1 });
    expect(memory.status().indexChars).toBeGreaterThan(0);

    const listed = await tool(memory, "MemoryList").run({ tag: "architecture" }, ctx());
    expect(listed.isError).toBeFalsy();
    expect(JSON.parse(listed.content).notes[0].path).toBe("architecture/overview.md");

    const found = await tool(memory, "MemorySearch").run({ query: "engine" }, ctx());
    expect(found.isError).toBeFalsy();
    expect(JSON.parse(found.content).hits[0].path).toBe("architecture/overview.md");

    const read = await tool(memory, "MemoryRead").run({ path: "architecture/overview.md" }, ctx());
    expect(read.isError).toBeFalsy();
    expect(JSON.parse(read.content).content).toContain("The engine lives");

    const edited = await tool(memory, "MemoryEdit").run({
      path: "architecture/overview.md", oldText: "old value", newText: "new value", expectedSha256: meta.sha256,
    }, ctx());
    expect(edited.isError).toBeFalsy();
    const after = await tool(memory, "MemoryRead").run({ path: "architecture/overview.md" }, ctx());
    expect(JSON.parse(after.content).content).toContain("new value");

    const fresh = ctx("s2");
    const refused = await tool(memory, "MemoryDelete").run({ path: "architecture/overview.md" }, fresh);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("has not been read");

    const reader = ctx("s3");
    await tool(memory, "MemoryRead").run({ path: "architecture/overview.md" }, reader);
    const deleted = await tool(memory, "MemoryDelete").run({ path: "architecture/overview.md" }, reader);
    expect(deleted.isError).toBeFalsy();
    expect(existsSync(join(memory.scopes[0].root, "architecture/overview.md"))).toBe(false);
    expect(readdirSync(memory.scopes[0].trashRoot).filter((n) => n !== ".meta")).toHaveLength(1);
  } finally { env.cleanup(); }
});

test("memory path safety, size limit, and secret refusal", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true, settings: { maxNoteBytes: 256 } })!;
    const write = tool(memory, "MemoryWrite");

    for (const path of ["../escape.md", "/abs.md", "a/../../b.md", "C:/x.md", ".locks/x.md"]) {
      const out = await write.run({ path, content: "x" }, ctx());
      expect(out.isError).toBe(true);
    }

    const big = await write.run({ path: "big.md", content: "x".repeat(300) }, ctx());
    expect(big.isError).toBe(true);
    expect(big.content).toContain("size limit");

    const secret = await write.run({ path: "secret.md", content: "token sk-ant-abcdefghijklmnopqrstuvwxyz012345" }, ctx());
    expect(secret.isError).toBe(true);
    expect(secret.content).toContain("secret");
    expect(secret.content).not.toContain("abcdefghijklmnopqrstuvwxyz");

    const read = await tool(memory, "MemoryRead").run({ path: "../escape.md" }, ctx());
    expect(read.isError).toBe(true);
  } finally { env.cleanup(); }
});

test("supersede preserves the old note's own metadata", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const a = await tool(memory, "MemoryWrite").run({
      path: "architecture/a.md", content: "# A\n\nA body\n", tags: ["a"], sources: ["a.ts"], confidence: "low",
    }, ctx("author-a"));
    expect(a.isError).toBeFalsy();
    const b = await tool(memory, "MemoryWrite").run({
      path: "architecture/b.md", content: "# B\n\nB body\n", tags: ["b"], sources: ["b.ts"], confidence: "high",
      supersedes: "architecture/a.md",
    }, ctx("author-b"));
    expect(b.isError).toBeFalsy();

    const old = JSON.parse((await tool(memory, "MemoryRead").run({ path: "architecture/a.md" }, ctx("reader"))).content);
    expect(old.meta).toMatchObject({
      status: "superseded", tags: ["a"], sources: ["a.ts"], confidence: "low", author: "author-a",
    });
    expect(old.meta.supersedes).toBeUndefined();
    expect(old.content).toContain("A body");

    const next = JSON.parse((await tool(memory, "MemoryRead").run({ path: "architecture/b.md" }, ctx("reader"))).content);
    expect(next.meta).toMatchObject({ status: "current", supersedes: "architecture/a.md", author: "author-b" });
  } finally { env.cleanup(); }
});

test("tags and sources round-trip through the frontmatter format", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const tags = ["a,b", "with space", 'quote"tag'];
    const sources = ["https://example.com/a,b", "C:\\x\\y.ts", "src/a.ts", 'a "quoted" source'];
    const wrote = await tool(memory, "MemoryWrite").run({
      path: "architecture/sources.md", content: "# Sources\n\nBody\n", tags, sources,
    }, ctx());
    expect(wrote.isError).toBeFalsy();
    const read = JSON.parse((await tool(memory, "MemoryRead").run({ path: "architecture/sources.md" }, ctx())).content);
    expect(read.meta.tags).toEqual(tags);
    expect(read.meta.sources).toEqual(sources);

    writeFileSync(join(memory.scopes[0].root, "legacy.md"), "---\ntitle: Legacy\nstatus: current\nconfidence: medium\nsources: a.ts, b.ts\n---\n\nLegacy body\n");
    const legacy = JSON.parse((await tool(memory, "MemoryRead").run({ path: "legacy.md" }, ctx())).content);
    expect(legacy.meta.sources).toEqual(["a.ts", "b.ts"]);
  } finally { env.cleanup(); }
});

test("secret scanning covers note metadata and sources", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const secret = ["sk", "ant", "abcdefghijklmnopqrstuvwxyz012345"].join("-");
    const out = await tool(memory, "MemoryWrite").run({
      path: "secret-source.md", content: "# Note\n\nBody\n", sources: [secret],
    }, ctx());
    expect(out.isError).toBe(true);
    expect(out.content).toContain("secret");
    expect(out.content).not.toContain(secret);
    expect(existsSync(join(memory.scopes[0].root, "secret-source.md"))).toBe(false);
  } finally { env.cleanup(); }
});

test("reserved names are blocked case-insensitively", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const write = tool(memory, "MemoryWrite");
    for (const path of ["project.json", "PROJECT.JSON", "events.jsonl", "EVENTS.1.JSONL", ".locks/x.md", ".LOCKS/x.md", ".Trash/x.md"]) {
      const out = await write.run({ path, content: "# Reserved\n" }, ctx());
      expect(out.isError).toBe(true);
    }
    const read = await tool(memory, "MemoryRead").run({ path: "project.json" }, ctx());
    expect(read.isError).toBe(true);
  } finally { env.cleanup(); }
});

test("append, rename, and concurrent create keep the store consistent", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const created = await tool(memory, "MemoryWrite").run({
      path: "architecture/note.md", content: "# Note\n\nfirst\n",
    }, ctx());
    expect(created.isError).toBeFalsy();
    const sha = JSON.parse(created.content).sha256;

    const appended = await tool(memory, "MemoryEdit").run({
      path: "architecture/note.md", oldText: "", newText: "second\n", expectedSha256: sha,
    }, ctx());
    expect(appended.isError).toBeFalsy();
    const afterAppend = JSON.parse((await tool(memory, "MemoryRead").run({ path: "architecture/note.md" }, ctx())).content);
    expect(afterAppend.content).toContain("first");
    expect(afterAppend.content).toContain("second");

    const renamed = await tool(memory, "MemoryEdit").run({
      path: "architecture/note.md", oldText: "", newText: "third\n", renameTo: "architecture/renamed.md",
    }, ctx());
    expect(renamed.isError).toBeFalsy();
    expect(existsSync(join(memory.scopes[0].root, "architecture/note.md"))).toBe(false);
    const afterRename = JSON.parse((await tool(memory, "MemoryRead").run({ path: "architecture/renamed.md" }, ctx())).content);
    expect(afterRename.content).toContain("third");

    await tool(memory, "MemoryWrite").run({ path: "architecture/other.md", content: "# Other\n\nBody\n" }, ctx());
    const collision = await tool(memory, "MemoryEdit").run({
      path: "architecture/renamed.md", oldText: "", newText: "x", renameTo: "architecture/other.md",
    }, ctx());
    expect(collision.isError).toBe(true);

    const [one, two] = await Promise.all([
      tool(memory, "MemoryWrite").run({ path: "architecture/race.md", content: "# Race\n\none\n" }, ctx("writer-one")),
      tool(memory, "MemoryWrite").run({ path: "architecture/race.md", content: "# Race\n\ntwo\n" }, ctx("writer-two")),
    ]);
    expect([one.isError, two.isError].filter(Boolean)).toHaveLength(1);
  } finally { env.cleanup(); }
});

test("read-only and spec sessions get read-only rules and no write tools; children get one rules block", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const base = { modelId: MODEL.id, reasoningEffort: "off" as const, interactionMode: "auto" as const, autonomyLevel: "off" as const };
    const readOnly = makeStubSession(() => text("ok"), { cwd: env.repo, memory, settings: base });
    readOnly.session.addUserMessage("hello");
    await readOnly.session.idle();
    const readOnlyNames = readOnly.session.tools().map((t) => t.name);
    expect(readOnlyNames).toContain("MemoryRead");
    expect(readOnlyNames).not.toContain("MemoryWrite");
    const readOnlySystem = readOnly.requests[0].system.join("\n");
    expect(readOnlySystem).toContain("This session can read memory");
    expect(readOnlySystem).not.toContain("Use MemoryList, MemoryRead, MemorySearch, MemoryWrite, MemoryEdit, and MemoryDelete");

    const spec = makeStubSession(() => text("ok"), {
      cwd: env.repo, memory,
      settings: { ...base, interactionMode: "spec", autonomyLevel: "high" },
    });
    spec.session.addUserMessage("hello");
    await spec.session.idle();
    expect(spec.session.tools().map((t) => t.name)).not.toContain("MemoryWrite");
    expect(spec.requests[0].system.join("\n")).toContain("This session can read memory");

    const child = makeStubSession(() => text("ok"), { cwd: env.repo, memory, isChild: true });
    child.session.addUserMessage("hello");
    await child.session.idle();
    const childSystem = child.requests[0].system.join("\n");
    expect(childSystem.split("Persistent memory").length - 1).toBe(1);
    expect(childSystem).toContain("This session can read memory");
  } finally { env.cleanup(); }
});

test("large stores report scanned and truncated instead of a false total", async () => {
  const env = repo();
  try {
    const small = createMemorySession({
      cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true, settings: { maxNotes: 50 },
    })!;
    const root = small.scopes[0].root;
    mkdirSync(join(root, "notes"), { recursive: true });
    for (let i = 0; i < 205; i++) {
      writeFileSync(join(root, "notes", `n${String(i).padStart(3, "0")}.md`),
        `---\ntitle: Note ${i}\nstatus: current\nconfidence: medium\n---\n\nBody ${i}\n`);
    }
    writeFileSync(join(root, "notes", "zzz.md"), "---\ntitle: Needle\nstatus: current\nconfidence: medium\n---\n\nneedleword\n");

    const listed = JSON.parse((await tool(small, "MemoryList").run({ limit: 200 }, ctx())).content);
    expect(listed).toMatchObject({ scanned: 50, matched: 50, truncated: true, totalExact: false });
    expect(listed.total).toBeUndefined();

    const searched = JSON.parse((await tool(small, "MemorySearch").run({ query: "needleword" }, ctx())).content);
    expect(searched).toMatchObject({ scanned: 50, truncated: true, totalExact: false });
    expect(searched.hits).toEqual([]);

    const full = createMemorySession({
      cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true, settings: { maxNotes: 500 },
    })!;
    const all = JSON.parse((await tool(full, "MemoryList").run({ limit: 200 }, ctx())).content);
    expect(all).toMatchObject({ scanned: 206, total: 206, totalExact: true });
    const found = JSON.parse((await tool(full, "MemorySearch").run({ query: "needleword" }, ctx())).content);
    expect(found).toMatchObject({ scanned: 206, matched: 1, total: 1, totalExact: true, truncated: false });
    expect(found.hits).toHaveLength(1);
  } finally { env.cleanup(); }
});

test("session injects memory rules, the bounded index, and the seven tools only when enabled", async () => {
  const env = repo();
  try {
    const enabled = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    await tool(enabled, "MemoryWrite").run({ path: "commands.md", content: "# Commands\n\nRun bun test.\n", sources: ["package.json"] }, ctx());
    const made = makeStubSession(() => text("ok"), { cwd: env.repo, memory: enabled });
    made.session.addUserMessage("hello");
    await made.session.idle();

    const names = made.session.tools().map((t) => t.name);
    expect(names).toContain("MemoryList");
    expect(names).toContain("MemoryWrite");
    expect(made.requests[0].system.join("\n")).toContain("Use MemoryList, MemoryRead, MemorySearch, MemoryAudit, MemoryWrite, MemoryEdit, and MemoryDelete");
    expect(JSON.stringify(made.requests[0])).toContain("<project_memory");
    expect(JSON.stringify(made.requests[0])).toContain("commands.md");

    const disabled = makeStubSession(() => text("ok"), { cwd: env.repo });
    disabled.session.addUserMessage("hello");
    await disabled.session.idle();
    expect(disabled.session.tools().map((t) => t.name)).not.toContain("MemoryWrite");
    expect(JSON.stringify(disabled.requests[0])).not.toContain("<project_memory");

    const child = makeStubSession(() => text("ok"), { cwd: env.repo, memory: enabled, isChild: true });
    expect(child.session.tools().map((t) => t.name)).toContain("MemoryRead");
    expect(child.session.tools().map((t) => t.name)).not.toContain("MemoryWrite");

    await tool(enabled, "MemoryWrite").run({ path: "new.md", content: "# New\n\nA note written later.\n" }, ctx());
    const refreshed = (made.session as any).refreshedContext(["<environment>", "<project_memory old>", "<todos>", "<skills>"]);
    expect(refreshed.some((b: string) => b.includes("<project_memory") && b.includes("new.md"))).toBe(true);
    expect(refreshed.some((b: string) => b.includes("project_memory old"))).toBe(false);

    expect(createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: false })).toBeUndefined();
    expect(createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: false })).toBeUndefined();
  } finally { env.cleanup(); }
});

test("permission gate allows reads and asks for writes and deletes at autonomy off", () => {
  expect(decide("MemoryRead", {}, permission())).toEqual({ decision: "allow" });
  expect(decide("MemorySearch", {}, permission())).toEqual({ decision: "allow" });
  expect(decide("MemoryAudit", {}, permission())).toEqual({ decision: "allow" });
  expect(decide("MemoryWrite", { path: "x.md" }, permission())).toMatchObject({ decision: "ask", confirmationType: "create" });
  expect(decide("MemoryEdit", { path: "x.md" }, permission())).toMatchObject({ decision: "ask", confirmationType: "edit" });
  expect(decide("MemoryDelete", { path: "x.md" }, permission())).toMatchObject({ decision: "ask", confirmationType: "edit" });
  expect(decide("MemoryWrite", {}, permission({ autonomy: "low" }))).toEqual({ decision: "allow" });
  expect(decide("MemoryDelete", {}, permission({ autonomy: "medium" }))).toEqual({ decision: "allow" });
  expect(decide("MemoryWrite", {}, permission({ interactionMode: "spec" })).decision).toBe("block");
});

test("native clients can list and call the memory tools", () => {
  for (const name of ["MemoryList", "MemoryRead", "MemorySearch", "MemoryAudit", "MemoryWrite", "MemoryEdit", "MemoryDelete"]) {
    expect(COORDINATION_TOOLS.has(name)).toBe(true);
  }
});

test("memory audit finds issues and MemoryEdit repairs metadata with a hash check", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const wrote = await tool(memory, "MemoryWrite").run({
      path: "stale.md", content: "# Stale\n\nOld claim\n", sources: ["missing.ts"], status: "stale", confidence: "low",
    }, ctx());
    expect(wrote.isError).toBeFalsy();
    const audit = JSON.parse((await tool(memory, "MemoryAudit").run({}, ctx())).content);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]).toMatchObject({ path: "stale.md", status: "stale", confidence: "low" });
    expect(audit.entries[0].issues.map((i: any) => i.kind)).toEqual(expect.arrayContaining(["source_missing", "stale_status"]));
    const sha = audit.entries[0].sha256;

    const wrong = await tool(memory, "MemoryEdit").run({ path: "stale.md", oldText: "", newText: "", expectedSha256: "wrong", status: "current" }, ctx());
    expect(wrong.isError).toBe(true);

    const repaired = await tool(memory, "MemoryEdit").run({
      path: "stale.md", oldText: "", newText: "", expectedSha256: sha, status: "current", confidence: "high", sources: ["src.ts"], title: "Repaired",
    }, ctx());
    expect(repaired.isError).toBeFalsy();
    const read = JSON.parse((await tool(memory, "MemoryRead").run({ path: "stale.md" }, ctx())).content);
    expect(read.meta).toMatchObject({ status: "current", confidence: "high", sources: ["src.ts"], title: "Repaired" });
    expect(read.content).toContain("Old claim");
    const after = JSON.parse((await tool(memory, "MemoryAudit").run({}, ctx())).content);
    expect(after.entries.find((e: any) => e.path === "stale.md")?.issues.map((i: any) => i.kind) ?? []).not.toContain("stale_status");
  } finally { env.cleanup(); }
});

test("index relevance selection puts query matches first and keeps them in large stores", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    await tool(memory, "MemoryWrite").run({ path: "auth.md", content: "# Auth\n\nauthentication token login\n" }, ctx());
    await tool(memory, "MemoryWrite").run({ path: "db.md", content: "# Database\n\ndatabase migration schema\n" }, ctx());
    await tool(memory, "MemoryWrite").run({ path: "ui.md", content: "# UI\n\nfrontend styling\n" }, ctx());
    const block = memory.refresh("database migration").join("\n");
    expect(block.indexOf("db.md")).toBeLessThan(block.indexOf("auth.md"));

    const large = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const root = large.scopes[0].root;
    mkdirSync(join(root, "bulk"), { recursive: true });
    for (let i = 0; i < 40; i++) writeFileSync(join(root, "bulk", `n${i}.md`), `---\ntitle: Bulk ${i}\nstatus: current\nconfidence: medium\nupdated: 2026-12-01T00:00:00.000Z\n---\n\nordinary note ${i}\n`);
    writeFileSync(join(root, "bulk", "needle.md"), "---\ntitle: Needle\nstatus: current\nconfidence: medium\nupdated: 2020-01-01T00:00:00.000Z\n---\n\ndatabase migration needle\n");
    expect(large.refresh("database migration").join("\n")).toContain("bulk/needle.md");
  } finally { env.cleanup(); }
});

test("semantic memory search and trash restore work", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    await tool(memory, "MemoryWrite").run({ path: "deploy.md", content: "# Deploy\n\ndeployment rollback procedure\n" }, ctx());
    await tool(memory, "MemoryWrite").run({ path: "style.md", content: "# Style\n\nfrontend colors and spacing\n" }, ctx());
    const semantic = JSON.parse((await tool(memory, "MemorySearch").run({ query: "rollback deployment", mode: "semantic" }, ctx())).content);
    expect(semantic.mode).toBe("semantic");
    expect(semantic.hits[0].path).toBe("deploy.md");

    const reader = ctx("reader");
    const read = JSON.parse((await tool(memory, "MemoryRead").run({ path: "deploy.md" }, reader)).content);
    const deleted = await tool(memory, "MemoryDelete").run({ path: "deploy.md", expectedSha256: read.sha256 }, reader);
    expect(deleted.isError).toBeFalsy();
    const trash = listTrashNotes(memory.scopes[0].trashRoot);
    expect(trash).toHaveLength(1);
    expect(trash[0].originalPath).toBe("deploy.md");
    const restored = restoreTrashedNote(memory.scopes[0].root, memory.scopes[0].trashRoot, trash[0].name);
    expect(restored).toEqual({ path: "deploy.md", restored: true });
    expect(JSON.parse((await tool(memory, "MemoryRead").run({ path: "deploy.md" }, ctx())).content).content).toContain("deployment rollback");
  } finally { env.cleanup(); }
});

test("workstream scopes and automatic capture stay opt-in", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({
      cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true,
      extraScopes: [workstreamMemoryScope("ws-test", env.repo, "Test workstream")],
    })!;
    expect(memory.scopes.map((s) => s.scope)).toEqual(["project", "workstream"]);
    const wrote = await tool(memory, "MemoryWrite").run({ scope: "workstream", path: "plan.md", content: "# Plan\n\nworkstream plan\n" }, ctx());
    expect(wrote.isError).toBeFalsy();
    expect(memory.refresh("plan").join("\n")).toContain("<workstream_memory");
    expect(memory.refresh("plan").join("\n")).toContain("plan.md");

    const captured = await captureTurnMemory(memory, {
      sessionId: "sess-1", userText: "Fix auth", assistantText: "Updated src.ts and verified tests.",
      messages: [{ id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Edit", input: { path: "src.ts" } }] } as any],
      cwd: env.repo,
    });
    expect(captured.skipped).toBe("autoCapture off");

    const auto = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true, settings: { autoCapture: true } })!;
    const made = await captureTurnMemory(auto, {
      sessionId: "sess-1", userText: "Fix auth", assistantText: "Updated src.ts and verified tests.",
      messages: [{ id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Edit", input: { path: "src.ts" } }] } as any],
      cwd: env.repo,
    });
    expect(made.path).toStartWith("captures/");
    const note = JSON.parse((await tool(auto, "MemoryRead").run({ path: made.path }, ctx())).content);
    expect(note.meta).toMatchObject({ status: "tentative", confidence: "low", sources: ["src.ts"] });

    const autoTurn = createMemorySession({ cwd: env.repo, sessionId: "s-auto", enabled: true, projectTrusted: true, settings: { autoCapture: true } })!;
    const turn = makeStubSession(() => text("Finished the auth fix."), { cwd: env.repo, memory: autoTurn });
    turn.session.addUserMessage("Fix the auth bug");
    await turn.session.idle();
    expect(listNotes(autoTurn.scopes[0].root).some((n) => n.path.startsWith("captures/") && n.title.includes("auth"))).toBe(true);
  } finally { env.cleanup(); }
});

test("a child subagent gets the parent memory only inside the same repository", () => {
  const env = repo();
  try {
    const parent = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    expect(childMemorySession(parent, "same", env.repo)).toBe(parent);
    const other = join(env.root, "other-repo");
    mkdirSync(other, { recursive: true });
    git(other, "init");
    const cross = childMemorySession(parent, "cross", other)!;
    expect(cross).toBeDefined();
    expect(cross.project.id).not.toBe(parent.project.id);
    expect(cross.scopes[0].root).not.toBe(parent.scopes[0].root);
  } finally { env.cleanup(); }
});

test("daemon memory RPC methods list, read, audit, delete, and restore notes", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    const api = memoryMethods();
    const scopes = (api.memory_scopes({}) as any).scopes;
    expect(scopes.some((s: any) => s.kind === "project" && s.id === memory.project.id)).toBe(true);
    const ref = { scopeKind: "project", scopeId: memory.project.id };
    await (api.memory_write as any)({ ...ref, path: "rpc.md", content: "# RPC\n\nRPC body\n", sources: ["src.ts"] });
    const listed = api.memory_list({ ...ref, limit: 10 }) as any;
    expect(listed.notes.map((n: any) => n.path)).toContain("rpc.md");
    const read = api.memory_read({ ...ref, path: "rpc.md" }) as any;
    expect(read.content).toContain("RPC body");
    const audit = api.memory_audit(ref) as any;
    expect(audit.entries).toEqual([]);
    await (api.memory_delete as any)({ ...ref, path: "rpc.md", expectedSha256: read.sha256 });
    const trash = api.memory_trash(ref) as any;
    expect(trash.entries).toHaveLength(1);
    const restored = api.memory_restore({ ...ref, name: trash.entries[0].name }) as any;
    expect(restored.path).toBe("rpc.md");
  } finally { env.cleanup(); }
});

test("memory bundles export and import notes for sharing", async () => {
  const env = repo();
  try {
    const memory = createMemorySession({ cwd: env.repo, sessionId: "s1", enabled: true, projectTrusted: true })!;
    await tool(memory, "MemoryWrite").run({ path: "shared.md", content: "# Shared\n\nTeam knowledge\n", tags: ["team"] }, ctx());
    const bundle = exportMemoryBundle({ kind: "project", id: memory.project.id }, { cwd: env.repo });
    expect(bundle.notes).toHaveLength(1);
    expect(bundle.notes[0]!.path).toBe("shared.md");
    await tool(memory, "MemoryEdit").run({ path: "shared.md", oldText: "Team knowledge", newText: "Changed" }, ctx());
    const result = await importMemoryBundle({ kind: "project", id: memory.project.id }, bundle, { overwrite: true });
    expect(result).toMatchObject({ written: 1, skipped: 0 });
    const read = JSON.parse((await tool(memory, "MemoryRead").run({ path: "shared.md" }, ctx())).content);
    expect(read.content).toContain("Team knowledge");
  } finally { env.cleanup(); }
});
