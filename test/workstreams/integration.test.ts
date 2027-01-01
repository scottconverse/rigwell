import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../../src/core/types.ts";
import type { Session } from "../../src/agent/session.ts";
import { findModel, resolveModels } from "../../src/storage/models.ts";
import { loadSettings } from "../../src/storage/settings.ts";
import { createExecuteTool } from "../../src/tools/execute.ts";
import { git } from "../../src/worktree/git.ts";
import { WorktreeManager } from "../../src/worktree/manager.ts";
import { createWorkstreamService } from "../../src/workstreams/index.ts";
import { approvedIntegration, checkpoint, isAncestor, openIntegration } from "../../src/workstreams/integration.ts";
import { WorkstreamStore } from "../../src/workstreams/store.ts";
import { guardMemberShell } from "../../src/workstreams/shell-scope.ts";
import { approvedWriteScopes } from "../../src/workstreams/write-scope.ts";
import { makeHome } from "../e2e/helpers.ts";
import { startFakeAnthropic } from "../fakes/fake-anthropic.ts";
import { makeGitRepo, sh, tmp } from "../worktree/util.ts";

const ctxFor = (cwd: string): ToolContext => ({ cwd, sessionId: "test", readFiles: new Map(), signal: new AbortController().signal });

test("integration proposals reject unsafe branches and unvalidated auto-merge", () => {
  expect(approvedIntegration({ branch: "rigwell/workstream-test", validators: ["git status --short"], autoMerge: true })).toEqual({
    branch: "rigwell/workstream-test", validators: ["git status --short"], autoMerge: true,
  });
  for (const branch of ["../escape", "a..b", "/absolute", "refs//bad", ".hidden", "bad.lock"]) {
    expect(() => approvedIntegration({ branch })).toThrow();
  }
  expect(() => approvedIntegration({ autoMerge: true })).toThrow("requires at least one validator");
  expect(() => approvedIntegration({ validators: ["echo ok", "echo ok"] })).not.toThrow();
  expect(() => approvedIntegration({ validators: [""] })).toThrow();
});

test("shell scope keeps exact commands and worktree cwd inside the approval", async () => {
  const repo = makeGitRepo();
  const scope = approvedWriteScopes([{ name: "Writer", writeFiles: ["a.txt"], commands: ["git status --short"], shell: false }])![0]!;
  expect(scope).toEqual({ name: "Writer", writeFiles: ["a.txt"], commands: ["git status --short"] });
  expect(approvedWriteScopes([{ name: "Writer", writeFiles: ["a.txt"], shell: true }])![0]).toMatchObject({ shell: true });

  const denials: string[] = [];
  const denied = (d: { command?: string }) => denials.push(d.command ?? "");
  const runCommand = { name: "RunCommand", description: "", category: "other" as const, inputSchema: { type: "object" as const, properties: {} }, run: () => { throw new Error("RunCommand must be guarded before it runs"); } };
  const run = guardMemberShell(runCommand, { ...scope, commands: ["git status --short"] }, repo, denied);
  const allowed = await run.run({ command: "git status --short", cwd: repo }, ctxFor(repo));
  expect(allowed.isError).toBeFalsy();
  expect(await run.run({ command: "git log -1", cwd: repo }, ctxFor(repo))).toMatchObject({ isError: true });
  expect(await run.run({ command: "git status --short", cwd: tmpdir() }, ctxFor(repo))).toMatchObject({ isError: true });
  expect(denials).toHaveLength(2);

  const execute = guardMemberShell(createExecuteTool({ skipPermissions: true }), { ...scope, shell: false }, repo, denied);
  expect(await execute.run({ command: "git status --short" }, ctxFor(repo))).toMatchObject({ isError: true });
}, 20_000); // Windows Git Bash startup for RunCommand takes ~3 s per call.

test("an integration branch starts at the lead repository and members branch from it", async () => {
  const repo = makeGitRepo(), root = tmp("ws-int-root"), manager = new WorktreeManager({ root });
  const branch = "rigwell/workstream-unit";
  const w = { id: "integration01", title: "Unit", cwd: repo, integration: { branch, validators: [], autoMerge: false } };
  const integration = await openIntegration(w, manager);
  expect(integration.path).not.toBe(repo);
  expect((await git(integration.path, ["symbolic-ref", "--short", "HEAD"])).stdout.trim()).toBe(branch);
  expect(existsSync(join(integration.path, "a.txt"))).toBe(true);

  const member = await manager.create({ repoRoot: repo, sessionId: "member0001", branch: "rigwell/workstream-unit-member", baseRef: branch, lifecycle: "persistent" });
  writeFileSync(join(member.path, "owned.txt"), "member\n");
  sh(member.path, "add", ".");
  expect((await git(member.path, ["commit", "-qm", "member work"])).code).toBe(0);
  expect(await isAncestor(member.path, branch, "HEAD")).toBe(true);

  writeFileSync(join(integration.path, "integration.txt"), "lead\n");
  await git(integration.path, ["add", "."]);
  expect((await git(integration.path, ["commit", "-qm", "integration work"])).code).toBe(0);
  expect(await isAncestor(member.path, branch, "HEAD")).toBe(false);

  writeFileSync(join(member.path, "a.txt"), "changed\n");
  expect(await checkpoint(member.path, ["a.txt"], "Checkpoint test")).not.toBeNull();
  expect((await git(member.path, ["status", "--porcelain"])).stdout.trim()).toBe("");
});

const directSpec = (url: string) => ({ provider: "anthropic" as const, url, displayName: "Direct" });
const leadSession = (cwd: string, modelId: string): Session => ({ id: crypto.randomUUID(), cwd, uiMessages: () => [], settings: { modelId, reasoningEffort: "low", autonomyLevel: "low" } } as unknown as Session);

test("the lead can sync and merge a member into the integration branch after validators pass", async () => {
  const fake = await startFakeAnthropic(Array.from({ length: 20 }, () => ({ text: "Work complete" })));
  process.env.RIGWELL_HOME = makeHome([directSpec(fake.url)]);
  const cwd = makeGitRepo(), models = resolveModels(loadSettings({ cwd }).settings);
  const leadModel = models.find((m) => m.displayName === "Direct")!;
  const session = leadSession(cwd, leadModel.id);
  const service = createWorkstreamService();
  const conn = { session: () => session, notify: () => {}, request: async () => ({ selectedOption: "proceed_once" }) };
  const attached = service.attach(conn);
  try {
    const branch = `rigwell/workstream-${crypto.randomUUID().slice(0, 8)}`;
    const approved = await service.propose(conn, { title: "Merge test", goal: "Merge a member", plan: "One member", agents: [{ name: "Writer", writeFiles: ["owned.txt"], commands: ["git status --short"], shell: true }], integration: { branch, validators: ["git status --short"], autoMerge: true } });
    expect(approved.accepted).toBe(true);
    const store = new WorkstreamStore(approved.workstreamId!);
    expect(store.read().integration).toMatchObject({ branch, autoMerge: true });
    expect(store.read().integration?.path).toBeTruthy();
    const spawned = await service.spawn(session, { name: "Writer", role: "task", prompt: "Write owned.txt" });
    await service.members.get(spawned.agentId)!.connection.session!.idle();
    const row = store.agent(spawned.agentId)!;
    expect(row.commands).toEqual(["git status --short"]);
    expect(row.shell).toBe(true);
    expect(row.tools).toContain("RunCommand");
    expect(row.tools).toContain("Execute");
    expect(row.worktreePath).toBeTruthy();
    expect(await isAncestor(row.worktreePath!, branch, "HEAD")).toBe(true);
    const memberSession = service.members.get(spawned.agentId)!.connection.session!;
    const memberAttached = service.attach({ session: () => memberSession, notify: () => {} });
    try {
      const runCommand = memberAttached.wrapTools([]).find((t) => t.name === "RunCommand")!;
      expect(runCommand).toBeTruthy();
      expect(await runCommand.run({ command: "git log -1", cwd: row.cwd }, ctxFor(row.cwd!))).toMatchObject({ isError: true });
      expect(await runCommand.run({ command: "git status --short", cwd: row.cwd }, ctxFor(row.cwd!))).not.toMatchObject({ isError: true });
    } finally { memberAttached.close(); }
    writeFileSync(join(row.worktreePath!, "owned.txt"), "merged\n");
    sh(row.worktreePath!, "add", ".");
    sh(row.worktreePath!, "commit", "-qm", "writer result");

    const leadTools = attached.wrapTools([]);
    const sync = leadTools.find((t) => t.name === "SyncAgent")!, merge = leadTools.find((t) => t.name === "MergeAgent")!;
    expect(sync && merge).toBeTruthy();
    store.updateAgent(spawned.agentId, { status: "working" });
    const busy = await sync!.run({ agentId: spawned.agentId }, ctxFor(cwd));
    expect(JSON.parse(busy.content)).toMatchObject({ ok: false, reason: "member_busy", status: "working" });
    expect((await git(row.worktreePath!, ["status", "--porcelain"])).stdout.trim()).toBe("");
    store.updateAgent(spawned.agentId, { status: "idle" });
    writeFileSync(join(row.worktreePath!, "a.txt"), "dirty\n");
    const refused = await sync!.run({ agentId: spawned.agentId }, ctxFor(cwd));
    expect(JSON.parse(refused.content)).toMatchObject({ ok: false, reason: "dirty", files: ["a.txt"] });
    const checkpointed = await sync!.run({ agentId: spawned.agentId, checkpoint: true }, ctxFor(cwd));
    expect(checkpointed.isError).toBeUndefined();
    expect(JSON.parse(checkpointed.content)).toMatchObject({ ok: true, checkpointed: expect.any(String) });
    const syncResult = await sync!.run({ agentId: spawned.agentId }, ctxFor(cwd));
    if (syncResult.isError) throw new Error(`SyncAgent failed: ${syncResult.content}`);
    expect(JSON.parse(syncResult.content)).toMatchObject({ ok: true, branch: row.branch });
    const mergeResult = await merge!.run({ agentId: spawned.agentId, approve: true }, ctxFor(cwd));
    expect(mergeResult.isError).toBeUndefined();
    expect(JSON.parse(mergeResult.content)).toMatchObject({ ok: true, into: branch });
    expect(existsSync(join(store.read().integration!.path!, "owned.txt"))).toBe(true);
    expect(store.events().some((e) => e.type === "member_merged")).toBe(true);

    const integrationPath = store.read().integration!.path!;
    writeFileSync(join(integrationPath, "a.txt"), "integration side\n");
    sh(integrationPath, "add", "a.txt"); sh(integrationPath, "commit", "-qm", "integration side");
    writeFileSync(join(row.worktreePath!, "a.txt"), "member side\n");
    sh(row.worktreePath!, "add", "a.txt"); sh(row.worktreePath!, "commit", "-qm", "member side");
    const conflict = await sync!.run({ agentId: spawned.agentId }, ctxFor(cwd));
    expect(JSON.parse(conflict.content)).toMatchObject({ ok: false, reason: "conflict", files: ["a.txt"], aborted: true });
    expect((await git(row.worktreePath!, ["status", "--porcelain"])).stdout.trim()).toBe("");
  } finally {
    attached.close();
    await service.stop();
    fake.stop();
  }
}, 30_000);

test("archiving a workstream keeps its integration worktree by default and safely cleans it when requested", async () => {
  const fake = await startFakeAnthropic(Array.from({ length: 4 }, () => ({ text: "ok" })));
  const makeFixture = async () => {
    process.env.RIGWELL_HOME = makeHome([directSpec(fake.url)]);
    const cwd = makeGitRepo();
    const model = resolveModels(loadSettings({ cwd }).settings).find((m) => m.displayName === "Direct")!;
    const session = leadSession(cwd, model.id);
    const service = createWorkstreamService();
    const conn = { session: () => session, notify: () => {}, request: async () => ({ selectedOption: "proceed_once" }) };
    const attached = service.attach(conn);
    const branch = `rigwell/workstream-${crypto.randomUUID().slice(0, 8)}`;
    const approved = await service.propose(conn, { title: "Archive test", goal: "Check cleanup", plan: "None", agents: [], integration: { branch } });
    expect(approved.accepted).toBe(true);
    const store = new WorkstreamStore(approved.workstreamId!);
    const integrationPath = store.read().integration!.path!;
    return { cwd, branch, service, attached, store, integrationPath };
  };
  try {
    // 1. Default archive keeps integration worktree and branch.
    const keep = await makeFixture();
    try {
      const archived = await keep.service.archiveWorkstream(keep.store.id);
      expect(archived.integrationWorktreeKept).toBe(true);
      expect(existsSync(keep.integrationPath)).toBe(true);
      expect((await git(keep.cwd, ["show-ref", "--verify", "-q", `refs/heads/${keep.branch}`])).code).toBe(0);
    } finally { keep.attached.close(); await keep.service.stop(); }

    // 2. Opt-in cleanup removes a clean integration worktree while keeping its branch.
    const clean = await makeFixture();
    try {
      const archived = await clean.service.archiveWorkstream(clean.store.id, true);
      expect(archived.integrationWorktreeKept).toBe(false);
      expect(existsSync(clean.integrationPath)).toBe(false);
      expect((await git(clean.cwd, ["show-ref", "--verify", "-q", `refs/heads/${clean.branch}`])).code).toBe(0);
      expect(clean.store.events().at(-1)).toMatchObject({ type: "workstream_archived", integrationWorktreeKept: false });
    } finally { clean.attached.close(); await clean.service.stop(); }

    // 3. Opt-in cleanup preserves a dirty integration worktree.
    const dirty = await makeFixture();
    try {
      writeFileSync(join(dirty.integrationPath, "dirty.txt"), "keep me\n");
      const archived = await dirty.service.archiveWorkstream(dirty.store.id, true);
      expect(archived.integrationWorktreeKept).toBe(true);
      expect(existsSync(join(dirty.integrationPath, "dirty.txt"))).toBe(true);
      expect(dirty.store.events().at(-1)).toMatchObject({ type: "workstream_archived", integrationWorktreeKept: true });
    } finally { dirty.attached.close(); await dirty.service.stop(); }
  } finally {
    fake.stop();
  }
}, 30_000);
