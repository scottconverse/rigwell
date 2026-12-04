import { describe, expect, test } from "bun:test";
import { loopMain } from "../../src/cli/loop.ts";
import { tmpEnv } from "../storage/helpers.ts";

function capture(cwd: string, now?: () => number) {
  return async (argv: string[]) => {
    let stdout = "";
    let stderr = "";
    const code = await loopMain(argv, {
      cwd,
      now,
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
    });
    return { code, stdout, stderr };
  };
}

describe("rigwell loop CLI", () => {
  test("create, list, pause, resume, and cancel lifecycle", async () => {
    const env = tmpEnv();
    const fixedNow = Date.UTC(2026, 5, 1, 10, 15, 0);
    const run = capture(env.root, () => fixedNow);
    try {
      // Create loop with short interval, session, and max-continuations
      const created = await run([
        "create",
        "--interval",
        "15m",
        "--prompt",
        "Check CI status and summarize failures",
        "--session",
        "sess-alpha",
        "--max-continuations",
        "4",
        "--json",
      ]);
      expect(created.code).toBe(0);
      const loop1 = JSON.parse(created.stdout);
      expect(loop1.id).toBeTruthy();
      expect(loop1.status).toBe("active");
      expect(loop1.source).toBe("loop_command");
      expect(loop1.sessionId).toBe("sess-alpha");
      expect(loop1.maxContinuations).toBe(4);
      expect(loop1.prompt).toBe("Check CI status and summarize failures");
      expect(loop1.schedule.recurring).toBe(true);
      expect(typeof loop1.schedule.nextRunAt).toBe("number");

      // Create second loop with 5-field cron expression in another session
      const created2 = await run([
        "create",
        "--interval",
        "*/10 * * * *",
        "--prompt",
        "Run smoke check",
        "--session",
        "sess-beta",
        "--json",
      ]);
      expect(created2.code).toBe(0);
      const loop2 = JSON.parse(created2.stdout);
      expect(loop2.schedule.expression).toBe("*/10 * * * *");

      // List all active loops
      const all = await run(["list", "--json"]);
      expect(all.code).toBe(0);
      expect(JSON.parse(all.stdout).loops).toHaveLength(2);

      // Filter list by session
      const filtered = await run(["list", "--session", "sess-alpha", "--json"]);
      expect(filtered.code).toBe(0);
      const alphaLoops = JSON.parse(filtered.stdout).loops;
      expect(alphaLoops).toHaveLength(1);
      expect(alphaLoops[0].id).toBe(loop1.id);
      expect(alphaLoops[0].maxContinuations).toBe(4);

      // Pause loop1
      const paused = await run(["pause", loop1.id, "--json"]);
      expect(paused.code).toBe(0);
      expect(JSON.parse(paused.stdout).status).toBe("paused");

      // Resume loop1
      const resumed = await run(["resume", loop1.id, "--json"]);
      expect(resumed.code).toBe(0);
      expect(JSON.parse(resumed.stdout).status).toBe("active");

      // Cancel loop1
      const cancelled = await run(["cancel", loop1.id, "--json"]);
      expect(cancelled.code).toBe(0);
      expect(JSON.parse(cancelled.stdout).status).toBe("cancelled");

      // Cancelled loop cannot be resumed
      const resumeCancelled = await run(["resume", loop1.id]);
      expect(resumeCancelled.code).toBe(1);
      expect(resumeCancelled.stderr).toContain("cancelled");

      // Default list excludes cancelled loop; --all includes it
      const afterCancel = JSON.parse((await run(["list", "--json"])).stdout).loops;
      expect(afterCancel).toHaveLength(1);
      expect(afterCancel[0].id).toBe(loop2.id);

      const withAll = JSON.parse((await run(["list", "--all", "--json"])).stdout).loops;
      expect(withAll).toHaveLength(2);
    } finally {
      env.cleanup();
    }
  });

  test("validates arguments and handles unknown ids gracefully", async () => {
    const env = tmpEnv();
    const run = capture(env.root);
    try {
      expect((await run([])).code).toBe(2);
      expect((await run(["--help"])).code).toBe(0);
      expect((await run(["unknown"])).code).toBe(2);

      // Missing interval
      expect((await run(["create", "--prompt", "hi"])).code).toBe(2);
      // Missing prompt
      expect((await run(["create", "--interval", "15m"])).code).toBe(2);
      // Invalid max-continuations
      expect((await run(["create", "--interval", "15m", "--prompt", "hi", "--max-continuations", "0"])).code).toBe(2);
      // Invalid interval step (e.g. 7m not in LOOP_MINUTES)
      expect((await run(["create", "--interval", "7m", "--prompt", "hi"])).code).toBe(1);
      // Unknown loop id
      expect((await run(["pause", "doesnotexist"])).code).toBe(1);
      expect((await run(["cancel", "doesnotexist"])).code).toBe(1);
    } finally {
      env.cleanup();
    }
  });
});
