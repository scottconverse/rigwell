import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { decide } from "../../src/permissions/gate.ts";
import {
  DEFAULT_PR_AUTOFIX_CONFIG,
  formatPrAutofixWakeMessage,
  getWorkstreamPrAutofix,
  listWorkstreamPrs,
  prAutofixFilePath,
  recordPrAutofixDelivery,
  setPrAutofix,
  setWorkstreamPrAutofix,
} from "../../src/workstreams/pr-autofix.ts";
import { createTask } from "../../src/workstreams/tasks.ts";
import { setup } from "./helpers.ts";

describe("workstream PR auto-fix", () => {
  test("persists config overrides under pr-autofix.json, reads with {}, and resets fields with null", async () => {
    const env = await setup();
    try {
      const { store } = env;

      // Write user defaults in project settings to verify null-reset falls back to settings defaults
      const projectRigwell = path.join(env.cwd, ".rigwell");
      fs.mkdirSync(projectRigwell, { recursive: true });
      fs.writeFileSync(
        path.join(projectRigwell, "settings.json"),
        JSON.stringify({
          workstreams: {
            prAutofix: {
              enabled: true,
              deliveryLimit: 250,
              includeDraftPrs: true,
              updateTypes: { botComments: true },
            },
          },
        }),
      );

      // {} reads current without creating pr-autofix.json
      const initial = setWorkstreamPrAutofix(store, {});
      expect(fs.existsSync(prAutofixFilePath(store))).toBe(false);
      expect(initial.config.enabled).toBe(true);
      expect(initial.config.deliveryLimit).toBe(250);
      expect(initial.config.includeDraftPrs).toBe(true);
      expect(initial.config.updateTypes.botComments).toBe(true);
      expect(initial.config.updateTypes.failedChecks).toBe(DEFAULT_PR_AUTOFIX_CONFIG.updateTypes.failedChecks);

      // Apply workstream-specific overrides
      const updated = setWorkstreamPrAutofix(store, {
        enabled: false,
        deliveryLimit: 50,
        includeDraftPrs: false,
        updateTypes: { botComments: false, nonRequiredChecks: true },
      });
      expect(fs.existsSync(prAutofixFilePath(store))).toBe(true);
      expect(updated.config).toEqual({
        enabled: false,
        deliveryLimit: 50,
        includeDraftPrs: false,
        updateTypes: {
          failedChecks: true,
          nonRequiredChecks: true,
          reviewsAndComments: true,
          botComments: false,
          mergeConflicts: true,
        },
      });

      // Reset individual fields back to user defaults via null
      const resetSome = setWorkstreamPrAutofix(store, {
        deliveryLimit: null,
        updateTypes: { botComments: null },
      });
      expect(resetSome.config.deliveryLimit).toBe(250);
      expect(resetSome.config.updateTypes.botComments).toBe(true);
      expect(resetSome.config.updateTypes.nonRequiredChecks).toBe(true);

      // Reset entire updateTypes and enabled to defaults
      const resetAll = setWorkstreamPrAutofix(store, {
        enabled: null,
        includeDraftPrs: null,
        updateTypes: null,
      });
      expect(resetAll.config).toEqual(initial.defaults);
      expect(resetAll.overrides).toEqual({});

      // Validation checks
      expect(() => setWorkstreamPrAutofix(store, { deliveryLimit: 75 })).toThrow("deliveryLimit");
      expect(() => setWorkstreamPrAutofix(store, { updateTypes: { unknownKey: true } })).toThrow("Unknown updateTypes key");
    } finally {
      await env.close();
    }
  });

  test("manages per-PR subscriptions, delivery limit auto-pause, and task-linked PR listing", async () => {
    const env = await setup();
    try {
      const { store } = env;
      setWorkstreamPrAutofix(store, { enabled: true, deliveryLimit: 50 });

      const sub1 = setPrAutofix(store, { prUrl: "https://github.com/org/repo/pull/42/", enabled: true }, "sess-1");
      expect(sub1.subscription).toMatchObject({
        prUrl: "https://github.com/org/repo/pull/42",
        sessionId: "sess-1",
        enabled: true,
        paused: false,
        deliveries: 0,
      });

      // Link another PR from a workstream task
      createTask(store, {
        title: "Track PR #99",
        links: [{ pr_url: "https://github.com/org/repo/pull/99" }],
      });

      const listed = listWorkstreamPrs(store);
      expect(listed.prs.map((p) => p.prUrl)).toEqual([
        "https://github.com/org/repo/pull/42",
        "https://github.com/org/repo/pull/99",
      ]);

      // Record deliveries up to limit (50) and verify auto-pause
      let last = sub1.subscription;
      for (let i = 0; i < 50; i++) {
        last = recordPrAutofixDelivery(store, "https://github.com/org/repo/pull/42", 1000 + i);
      }
      expect(last.deliveries).toBe(50);
      expect(last.paused).toBe(true);
      expect(last.lastCheckedAt).toBe(1049);

      // Re-enabling explicitly clears paused flag
      const resumed = setPrAutofix(store, { prUrl: "https://github.com/org/repo/pull/42", enabled: true });
      expect(resumed.subscription.paused).toBe(false);
      expect(resumed.subscription.deliveries).toBe(50);

      // Invalid URL rejected
      expect(() => setPrAutofix(store, { prUrl: "not-a-url", enabled: true })).toThrow("valid http(s) URL");
    } finally {
      await env.close();
    }
  });

  test("formats wake messages for failed checks, review comments, and merge conflicts while respecting filters", () => {
    const baseConfig = {
      enabled: true,
      deliveryLimit: 50 as const,
      includeDraftPrs: false,
      updateTypes: {
        failedChecks: true,
        nonRequiredChecks: false,
        reviewsAndComments: true,
        botComments: false,
        mergeConflicts: true,
      },
    };
    const sub = {
      prUrl: "https://github.com/org/repo/pull/7",
      enabled: true,
      paused: false,
      deliveries: 3,
    };

    const ciMsg = formatPrAutofixWakeMessage(
      {
        kind: "failedChecks",
        prUrl: sub.prUrl,
        prNumber: 7,
        prTitle: "Add PR Auto-Fix",
        checkName: "bun test",
        conclusion: "failure",
        checkUrl: "https://github.com/org/repo/actions/runs/123",
        summary: "2 tests failed in pr-autofix.test.ts",
      },
      { config: baseConfig, subscription: sub },
    );
    expect(ciMsg).toContain("Failed required CI check");
    expect(ciMsg).toContain("bun test (failure)");
    expect(ciMsg).toContain("Delivery: 4/50");

    const commentMsg = formatPrAutofixWakeMessage(
      {
        kind: "reviewsAndComments",
        prUrl: sub.prUrl,
        author: "alice",
        filePath: "src/workstreams/pr-autofix.ts",
        line: 88,
        commentBody: "Please validate the URL protocol.",
      },
      { config: baseConfig, subscription: sub },
    );
    expect(commentMsg).toContain("New review feedback");
    expect(commentMsg).toContain("Author: alice");
    expect(commentMsg).toContain("src/workstreams/pr-autofix.ts:88");

    const conflictMsg = formatPrAutofixWakeMessage(
      {
        kind: "mergeConflicts",
        prUrl: sub.prUrl,
        conflictFiles: ["src/workstreams/index.ts", "src/permissions/gate.ts"],
      },
      { config: baseConfig, subscription: sub },
    );
    expect(conflictMsg).toContain("Merge conflicts detected");
    expect(conflictMsg).toContain("src/workstreams/index.ts, src/permissions/gate.ts");

    // Filtered out: draft PR when includeDraftPrs is false
    expect(
      formatPrAutofixWakeMessage(
        { kind: "failedChecks", prUrl: sub.prUrl, isDraft: true, checkName: "lint" },
        { config: baseConfig, subscription: sub },
      ),
    ).toBeNull();

    // Allowed when includeDraftPrs is true
    expect(
      formatPrAutofixWakeMessage(
        { kind: "failedChecks", prUrl: sub.prUrl, isDraft: true, checkName: "lint" },
        { config: { ...baseConfig, includeDraftPrs: true }, subscription: sub },
      ),
    ).toContain("lint");

    // Filtered out: disabled update type (botComments)
    expect(
      formatPrAutofixWakeMessage(
        { kind: "botComments", prUrl: sub.prUrl, author: "dependabot[bot]", commentBody: "bump" },
        { config: baseConfig, subscription: sub },
      ),
    ).toBeNull();

    // Filtered out: delivery limit reached
    expect(
      formatPrAutofixWakeMessage(
        { kind: "failedChecks", prUrl: sub.prUrl, checkName: "ci" },
        { config: baseConfig, subscription: { ...sub, deliveries: 50 } },
      ),
    ).toBeNull();
  });

  test("exposes SetPrAutofix & SetWorkstreamPrAutofix tools, permission gate allow, and daemon RPCs", async () => {
    const env = await setup();
    try {
      const { store, attached, lead } = env;

      // Permission gate allows both tools even at autonomy=off
      const permCtx = { cwd: env.cwd, autonomy: "off" as const, interactionMode: "auto" as const, skipPermissions: false, lists: { allow: [], deny: [], block: [] } };
      expect(decide("SetPrAutofix", { prUrl: "https://github.com/o/r/pull/1", enabled: true }, permCtx).decision).toBe("allow");
      expect(decide("SetWorkstreamPrAutofix", {}, permCtx).decision).toBe("allow");

      // Tools exposed via wrapTools
      const tools = attached.wrapTools([]);
      const setWsTool = tools.find((t) => t.name === "SetWorkstreamPrAutofix");
      const setPrTool = tools.find((t) => t.name === "SetPrAutofix");
      expect(setWsTool).toBeDefined();
      expect(setPrTool).toBeDefined();

      const ctx = { cwd: env.cwd, sessionId: lead.connection.session!.id, readFiles: new Map(), signal: new AbortController().signal };
      const wsRes = await setWsTool!.run({ enabled: true, deliveryLimit: 500, includeDraftPrs: true }, ctx);
      expect(wsRes.isError).toBeFalsy();
      expect((wsRes.data as any).config.deliveryLimit).toBe(500);

      const prRes = await setPrTool!.run({ prUrl: "https://github.com/org/repo/pull/12", enabled: true }, ctx);
      expect(prRes.isError).toBeFalsy();
      expect((prRes.data as any).subscription.enabled).toBe(true);

      // Daemon RPCs
      const rpcGet = attached.methods.get_workstream_pr_autofix({ id: store.id });
      expect(rpcGet.config.deliveryLimit).toBe(500);
      expect(rpcGet.subscriptions.length).toBe(1);

      const rpcSetWs = attached.methods.set_workstream_pr_autofix({ id: store.id, deliveryLimit: 1000 });
      expect(rpcSetWs.config.deliveryLimit).toBe(1000);

      const rpcSetPr = attached.methods.set_pr_autofix({ id: store.id, prUrl: "https://github.com/org/repo/pull/13", enabled: false });
      expect(rpcSetPr.subscription.prUrl).toBe("https://github.com/org/repo/pull/13");
      expect(rpcSetPr.subscription.enabled).toBe(false);

      const rpcList = attached.methods.list_workstream_prs({ id: store.id });
      expect(rpcList.prs.map((p: any) => p.prUrl)).toEqual([
        "https://github.com/org/repo/pull/12",
        "https://github.com/org/repo/pull/13",
      ]);

      // Verify durable read from disk matches
      expect(getWorkstreamPrAutofix(store).config.deliveryLimit).toBe(1000);
    } finally {
      await env.close();
    }
  });
});
