import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CronRunner,
  CronStore,
  DEFAULT_STOP_PHRASE,
  type CronHost,
} from "../../src/automations/crons.ts";
import {
  automationTools,
  createAutomationService,
  deleteAutomationMemory,
  editAutomationMemory,
  formatAutomationMemorySummary,
  injectAutomationMemoryPrompt,
  listAutomationMemory,
  readAutomationMemory,
  writeAutomationMemory,
} from "../../src/automations/index.ts";
import { MAX_MEMORY_FILE_BYTES, MEMORY_PROMPT_OPEN } from "../../src/automations/memory.ts";
import type { HeadlessRequest, HeadlessRunner } from "../../src/automations/runner.ts";
import { loopMain } from "../../src/cli/loop.ts";
import { FakeClock } from "./helpers.ts";

function makeTempHome(prefix = "rigwell-tier23-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  process.env.RIGWELL_HOME = dir;
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("continuous session goals", () => {
  test("continues turns up to maxContinuations and then marks max_reached", () => {
    const env = makeTempHome();
    try {
      const clock = new FakeClock(Date.parse("2026-06-01T10:00:00Z"));
      const injected: [string, string][] = [];
      const host: CronHost = {
        isLive: () => true,
        isBusy: () => false,
        inject: (sid, prompt) => {
          injected.push([sid, prompt]);
          return true;
        },
      };
      const store = new CronStore(clock);
      const runner = new CronRunner(store, host, clock);

      const initial = store.setSessionGoal("sess-goal-1", {
        prompt: "Refactor all modules until tests pass",
        maxContinuations: 2,
      });
      expect(initial.status).toBe("active");
      expect(initial.continuationsUsed).toBe(0);
      expect(initial.maxContinuations).toBe(2);

      // Persisted cleanly and does not pollute cron list
      expect(store.list({ sessionId: "sess-goal-1" })).toHaveLength(0);
      expect(store.getSessionGoal("sess-goal-1")).toEqual(initial);

      // Turn 1 finishes without stopPhrase -> continuation #1 dispatched
      const t1 = runner.onTurnCompleted("sess-goal-1", "Working on module A...");
      expect(t1.action).toBe("continued");
      expect(t1.goal?.continuationsUsed).toBe(1);
      expect(t1.goal?.status).toBe("active");
      expect(injected).toHaveLength(1);
      expect(injected[0]![1]).toContain("[Goal continuation 1/2]");
      expect(injected[0]![1]).toContain(DEFAULT_STOP_PHRASE);

      // Turn 2 finishes without stopPhrase -> continuation #2 dispatched
      const t2 = runner.onTurnCompleted("sess-goal-1", "Working on module B...");
      expect(t2.action).toBe("continued");
      expect(t2.goal?.continuationsUsed).toBe(2);
      expect(t2.goal?.status).toBe("active");
      expect(injected).toHaveLength(2);
      expect(injected[1]![1]).toContain("[Goal continuation 2/2]");

      // Turn 3 finishes without stopPhrase -> cap reached, no further dispatch
      const t3 = runner.onTurnCompleted("sess-goal-1", "Still working...");
      expect(t3.action).toBe("max_reached");
      expect(t3.goal?.status).toBe("max_reached");
      expect(t3.goal?.continuationsUsed).toBe(2);
      expect(injected).toHaveLength(2);

      // Subsequent turns do nothing
      const t4 = runner.onTurnCompleted("sess-goal-1", "More text");
      expect(t4.action).toBe("none");
      expect(injected).toHaveLength(2);
    } finally {
      env.cleanup();
    }
  });

  test("stops early when assistant response contains stopPhrase (default or custom)", () => {
    const env = makeTempHome();
    try {
      const clock = new FakeClock(Date.parse("2026-06-01T10:00:00Z"));
      const injected: [string, string][] = [];
      const host: CronHost = {
        isLive: () => true,
        isBusy: () => false,
        inject: (sid, prompt) => {
          injected.push([sid, prompt]);
          return true;
        },
      };
      const store = new CronStore(clock);
      const runner = new CronRunner(store, host, clock);

      // Custom stopPhrase
      store.setSessionGoal("sess-early", {
        prompt: "Fix lint warnings",
        maxContinuations: 5,
        stopPhrase: "ALL_LINT_CLEAN",
      });

      const t1 = runner.onTurnCompleted("sess-early", "Fixed 3 warnings, 2 left.");
      expect(t1.action).toBe("continued");
      expect(t1.goal?.continuationsUsed).toBe(1);
      expect(injected).toHaveLength(1);

      const t2 = runner.onTurnCompleted("sess-early", "All warnings resolved. ALL_LINT_CLEAN");
      expect(t2.action).toBe("completed");
      expect(t2.goal?.status).toBe("completed");
      expect(t2.goal?.continuationsUsed).toBe(1);
      expect(injected).toHaveLength(1);
      expect(store.getSessionGoal("sess-early")?.status).toBe("completed");

      // Default GOAL_COMPLETE stopPhrase
      store.setSessionGoal("sess-default-stop", {
        prompt: "Ship feature",
        maxContinuations: 3,
      });
      const d1 = runner.onTurnCompleted("sess-default-stop", "Everything is done. GOAL_COMPLETE");
      expect(d1.action).toBe("completed");
      expect(d1.goal?.status).toBe("completed");
      expect(d1.goal?.continuationsUsed).toBe(0);
      expect(injected).toHaveLength(1);
    } finally {
      env.cleanup();
    }
  });

  test("cancelling a session goal prevents further continuations", () => {
    const env = makeTempHome();
    try {
      const clock = new FakeClock(Date.parse("2026-06-01T10:00:00Z"));
      const injected: [string, string][] = [];
      const host: CronHost = {
        isLive: () => true,
        isBusy: () => false,
        inject: (sid, prompt) => {
          injected.push([sid, prompt]);
          return true;
        },
      };
      const store = new CronStore(clock);
      const runner = new CronRunner(store, host, clock);

      store.setSessionGoal("sess-cancel", { prompt: "Keep going", maxContinuations: 4 });
      const cancelled = store.cancelSessionGoal("sess-cancel");
      expect(cancelled?.status).toBe("cancelled");

      const out = runner.onTurnCompleted("sess-cancel", "Not done yet");
      expect(out.action).toBe("none");
      expect(injected).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  test("Loop tool and rigwell loop CLI expose goal and maxContinuations", async () => {
    const env = makeTempHome();
    try {
      const clock = new FakeClock(Date.parse("2026-06-01T10:15:00Z"));
      const svc = createAutomationService({ clock });
      const loopTool = automationTools(svc).find((t) => t.name === "Loop")!;
      const ctx = { sessionId: "sess-tool", cwd: env.dir } as never;

      // Start a loop with maxContinuations
      const startRes = await loopTool.run({ action: "start", interval: "15m", prompt: "ping", maxContinuations: 3 }, ctx);
      expect(startRes.isError).toBeFalsy();
      const started = JSON.parse(startRes.content);
      expect(started.maxContinuations).toBe(3);

      // Set session goal via Loop tool
      const goalRes = await loopTool.run(
        { action: "goal", prompt: "Finish migration", maxContinuations: 4, stopPhrase: "MIGRATION_DONE" },
        ctx,
      );
      expect(goalRes.isError).toBeFalsy();
      expect(JSON.parse(goalRes.content).goal).toEqual({
        prompt: "Finish migration",
        maxContinuations: 4,
        continuationsUsed: 0,
        stopPhrase: "MIGRATION_DONE",
        status: "active",
      });

      // List via Loop tool includes goal
      const listRes = await loopTool.run({ action: "list" }, ctx);
      const listed = JSON.parse(listRes.content);
      expect(listed.loops).toHaveLength(1);
      expect(listed.loops[0].maxContinuations).toBe(3);
      expect(listed.goal.prompt).toBe("Finish migration");

      // CLI loop list shows goal in JSON and text
      const runCli = async (argv: string[]) => {
        let stdout = "";
        let stderr = "";
        const code = await loopMain(argv, {
          cwd: env.dir,
          now: () => clock.now(),
          stdout: (s) => (stdout += s),
          stderr: (s) => (stderr += s),
        });
        return { code, stdout, stderr };
      };

      const cliListJson = await runCli(["list", "--session", "sess-tool", "--json"]);
      expect(cliListJson.code).toBe(0);
      expect(JSON.parse(cliListJson.stdout).goal.prompt).toBe("Finish migration");

      const cliListText = await runCli(["list", "--session", "sess-tool"]);
      expect(cliListText.code).toBe(0);
      expect(cliListText.stdout).toContain("goal: [active]");

      // CLI loop list with no goal shows goal: null
      const cliNoGoal = await runCli(["list", "--session", "sess-empty"]);
      expect(cliNoGoal.code).toBe(0);
      expect(cliNoGoal.stdout).toContain("goal: null");
      const cliNoGoalJson = await runCli(["list", "--session", "sess-empty", "--json"]);
      expect(JSON.parse(cliNoGoalJson.stdout).goal).toBeNull();

      // CLI loop cancel --goal cancels the session goal
      const cliCancelGoal = await runCli(["cancel", "--goal", "--session", "sess-tool", "--json"]);
      expect(cliCancelGoal.code).toBe(0);
      expect(JSON.parse(cliCancelGoal.stdout).goal.status).toBe("cancelled");
      expect(svc.crons.getSessionGoal("sess-tool")?.status).toBe("cancelled");
    } finally {
      env.cleanup();
    }
  });
});

describe("per-automation persistent memory", () => {
  test("CRUD operations, nested dirs, surgical edit & append, and 1 MiB cap", () => {
    const env = makeTempHome("rigwell-mem-");
    try {
      const autoDir = join(env.dir, "auto-1");
      expect(listAutomationMemory(autoDir)).toEqual([]);

      // Write nested and top-level files
      const w1 = writeAutomationMemory(autoDir, "notes.md", "Line 1\nLine 2\n");
      expect(w1.path).toBe("notes.md");
      expect(w1.sizeBytes).toBeGreaterThan(0);

      const w2 = writeAutomationMemory(autoDir, "daily/2026-06-01.md", "Summary: all green");
      expect(w2.path).toBe("daily/2026-06-01.md");

      const listed = listAutomationMemory(autoDir);
      expect(listed.map((f) => f.path)).toEqual(["daily/2026-06-01.md", "notes.md"]);

      // Read
      const r1 = readAutomationMemory(autoDir, "notes.md");
      expect(r1.content).toBe("Line 1\nLine 2\n");

      // Surgical edit
      const e1 = editAutomationMemory(autoDir, "notes.md", "Line 2", "Line 2 (updated)");
      expect(e1.content).toBe("Line 1\nLine 2 (updated)\n");
      expect(readAutomationMemory(autoDir, "notes.md").content).toBe("Line 1\nLine 2 (updated)\n");

      // Surgical edit throws when oldText not found
      expect(() => editAutomationMemory(autoDir, "notes.md", "NO_SUCH_TEXT", "x")).toThrow(/oldText not found/);

      // Append mode when oldText is empty
      const e2 = editAutomationMemory(autoDir, "notes.md", "", "Line 3\n");
      expect(e2.content).toBe("Line 1\nLine 2 (updated)\nLine 3\n");

      // 1 MiB cap enforcement
      const oversized = "a".repeat(MAX_MEMORY_FILE_BYTES + 1);
      expect(() => writeAutomationMemory(autoDir, "huge.txt", oversized)).toThrow(/1 MiB/);

      // Delete
      const del = deleteAutomationMemory(autoDir, "daily/2026-06-01.md");
      expect(del).toEqual({ path: "daily/2026-06-01.md", deleted: true });
      expect(listAutomationMemory(autoDir).map((f) => f.path)).toEqual(["notes.md"]);
      expect(() => readAutomationMemory(autoDir, "daily/2026-06-01.md")).toThrow(/not found/i);
    } finally {
      env.cleanup();
    }
  });

  test("blocks path traversal, absolute paths, null bytes, and escaping symlinks", () => {
    const env = makeTempHome("rigwell-mem-sec-");
    try {
      const autoDir = join(env.dir, "auto-sec");
      const outside = join(env.dir, "secret.txt");
      writeFileSync(outside, "top-secret");

      for (const badPath of [
        "../secret.txt",
        "sub/../../secret.txt",
        "..\\secret.txt",
        "/etc/passwd",
        "C:\\Windows\\win.ini",
        "notes\0.md",
        "",
        "   ",
      ]) {
        expect(() => writeAutomationMemory(autoDir, badPath, "x")).toThrow(/Invalid memory path/);
        expect(() => readAutomationMemory(autoDir, badPath)).toThrow(/Invalid memory path/);
        expect(() => deleteAutomationMemory(autoDir, badPath)).toThrow(/Invalid memory path/);
      }

      // Ensure memory directory exists, then plant a symlink escaping outside (skip if OS disallows symlinks)
      writeAutomationMemory(autoDir, "ok.md", "fine");
      let symlinkCreated = false;
      try {
        symlinkSync(outside, join(autoDir, "memory", "escape.txt"));
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow symlinks
      }
      if (symlinkCreated) {
        expect(() => readAutomationMemory(autoDir, "escape.txt")).toThrow(/symlinks are not allowed/i);
        expect(() => writeAutomationMemory(autoDir, "escape.txt", "overwrite")).toThrow(/symlinks are not allowed/i);
        expect(listAutomationMemory(autoDir).map((f) => f.path)).toEqual(["ok.md"]);
      }
    } finally {
      env.cleanup();
    }
  });

  test("injects memory summary into runner prompt and exposes daemon RPCs", async () => {
    const env = makeTempHome("rigwell-mem-rpc-");
    try {
      const clock = new FakeClock(Date.parse("2026-06-01T12:00:00Z"));
      const capturedRequests: HeadlessRequest[] = [];
      const runner: HeadlessRunner = async (req) => {
        capturedRequests.push(req);
        return { ok: true, sessionId: "run-sess-1", text: "Done" };
      };
      const svc = createAutomationService({ clock, runner });

      const a = svc.manager.create(
        { name: "Daily Triage", schedule: "daily" },
        "Review open issues and update triage notes.",
      );

      // Initially empty (internal state.json is excluded)
      expect((svc.methods.automation_memory_list!({ id: a.id }) as { files: unknown[] }).files).toEqual([]);

      // Write via RPC (full content)
      svc.methods.automation_memory_edit!({
        id: a.id,
        path: "triage-state.md",
        content: "Last triaged issue: #142\nKnown flaky test: auth.spec.ts",
      });

      // Edit via RPC (surgical oldText/newText)
      const edited = svc.methods.automation_memory_edit!({
        id: a.id,
        path: "triage-state.md",
        oldText: "#142",
        newText: "#150",
      }) as { content: string };
      expect(edited.content).toContain("#150");

      // Read via RPC
      const readRes = svc.methods.automation_memory_read!({
        id: a.id,
        path: "triage-state.md",
      }) as { path: string; content: string };
      expect(readRes.path).toBe("triage-state.md");
      expect(readRes.content).toContain("Last triaged issue: #150");

      // List via RPC
      const listRes = svc.methods.automation_memory_list!({ id: a.id }) as { files: { path: string }[] };
      expect(listRes.files.map((f) => f.path)).toEqual(["triage-state.md"]);

      // Running the automation injects the memory summary into the prompt
      const { done } = svc.manager.run(a.id);
      await done;
      expect(capturedRequests).toHaveLength(1);
      const prompt = capturedRequests[0]!.prompt;
      expect(prompt).toContain(MEMORY_PROMPT_OPEN);
      expect(prompt).toContain("triage-state.md");
      expect(prompt).toContain("Last triaged issue: #150");
      expect(capturedRequests[0]!.automationDir).toBe(a.dir);

      // injectAutomationMemoryPrompt is idempotent (does not double-inject)
      const onceMore = injectAutomationMemoryPrompt(prompt, a.dir);
      expect(onceMore).toBe(prompt);

      // Standalone injectAutomationMemoryPrompt injects into a raw prompt
      const rawInjected = injectAutomationMemoryPrompt("Check status", a.dir);
      expect(rawInjected).toContain(formatAutomationMemorySummary(a.dir));
      expect(rawInjected).toContain("Check status");

      // Delete via RPC
      const delRes = svc.methods.automation_memory_delete!({ id: a.id, path: "triage-state.md" }) as { deleted: boolean };
      expect(delRes.deleted).toBe(true);
      expect((svc.methods.automation_memory_list!({ id: a.id }) as { files: unknown[] }).files).toEqual([]);
    } finally {
      env.cleanup();
    }
  });
});
