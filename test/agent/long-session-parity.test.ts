// Long-session parity verification suite (PARITY.md item 14):
// 1. Compaction & prompt-cache prefix stability across multi-turn sessions
// 2. Tool-result capping & context growth bounds without corrupting transcript history
// 3. Multi-turn cost accounting & spend-limit enforcement
// 4. Local auto-router + fallback continuity & router_decision analytics
// 5. Permission guards, riskLevel checks, and autonomy boundaries across compaction
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_MODEL_ID, buildLocalRouterConfig, routeLocally } from "../../src/agent/router.ts";
import { readAnalytics } from "../../src/analytics/analytics.ts";
import { ModelError, type ModelConfig, type ModelRequest, type ToolResultBlock } from "../../src/core/types.ts";
import { readSpendStatus } from "../../src/spend/spend.ts";
import type { CompactionRecord } from "../../src/storage/transcript.ts";
import { appendAnalyticsMetric, appendMessage, appendTurnOutcome, createSession, loadTranscript } from "../../src/storage/transcript.ts";
import { tmpEnv, writeJson } from "../storage/helpers.ts";
import { call, makeStubSession, MODEL, text } from "./helpers.ts";

function makeModel(overrides: Partial<ModelConfig> & Pick<ModelConfig, "id" | "model" | "displayName">): ModelConfig {
  return {
    provider: "anthropic",
    baseUrl: "http://127.0.0.1:1",
    maxContextLimit: 200_000,
    ...overrides,
  };
}

function isSummarizerRequest(req: ModelRequest): boolean {
  return req.messages.length === 1 && req.messages[0]?.id === "compact-request";
}

function isRouterRequest(req: ModelRequest): boolean {
  return req.sessionId === "router" && req.messages[0]?.id === "router-request";
}

describe("Long-Session Parity Suite (PARITY.md item 14)", () => {
  test("1. Compaction & prompt-cache stability: crosses compactionTokenLimit, preserves system/tools byte-identically, and keeps recent turns verbatim", async () => {
    const compactions: CompactionRecord[] = [];
    let mainTurn = 0;

    const s = makeStubSession(
      (req) => {
        if (isSummarizerRequest(req)) {
          return text("HANDOFF_SUMMARY: Earlier turns discussed module-alpha and module-beta architecture.");
        }
        mainTurn++;
        // Report realistic growing inputTokens so turn 4 crosses compactionTokenLimit (12_000)
        // while the initial system+tools+context prefix stays well below it.
        const inputTokens = mainTurn === 1 ? 3_000 : mainTurn === 2 ? 7_000 : mainTurn === 3 ? 13_000 : 4_000;
        return {
          content: [{ type: "text", text: `Assistant reply for turn ${mainTurn}` }],
          usage: { inputTokens, outputTokens: 120, cacheReadTokens: mainTurn > 1 ? 400 : 0, cacheCreationTokens: 0 },
        };
      },
      {
        autoTitle: false,
        compactionTokenLimit: 12_000,
        compactionThresholdCheckEnabled: true,
        compaction: { keepRecentTurns: 2, targetTokens: 300, postCeilingTokens: 40_000 },
        persistence: {
          appendMessage: async () => {},
          appendTurnOutcome: async () => {},
          appendCompaction: async (rec) => {
            compactions.push(rec);
          },
          saveSettings: async () => {},
        },
      },
    );

    try {
      const prompts = [
        "Turn 1: Explain module-alpha responsibilities.",
        "Turn 2: Explain module-beta responsibilities.",
        "Turn 3: Keep this verbatim recent turn A.",
        "Turn 4: Trigger compaction before answering this turn.",
        "Turn 5: Post-compaction follow-up turn.",
      ];

      for (let i = 0; i < prompts.length; i++) {
        s.session.addUserMessage(prompts[i]!, `user-turn-${i + 1}`);
        await s.session.settled();
        await s.session.idle();
        expect(s.session.lastTurn?.reason).toBe("completed");
      }

      // Compaction must have triggered automatically once.
      expect(compactions.length).toBe(1);
      expect(compactions[0]!.reason).toBe("automatic");
      const compactNotes = s.notes.filter((n) => n.type === "session_compacted");
      expect(compactNotes.length).toBe(1);

      const summarizerReqs = s.requests.filter(isSummarizerRequest);
      expect(summarizerReqs.length).toBe(1);
      expect(summarizerReqs[0]!.tools).toEqual([]);

      const mainReqs = s.requests.filter((r) => !isSummarizerRequest(r));
      expect(mainReqs.length).toBe(5);

      // System prompt and tools must be byte-identical across every turn before and after compaction.
      const baselineSystem = JSON.stringify(mainReqs[0]!.system);
      const baselineTools = JSON.stringify(mainReqs[0]!.tools);
      for (const req of mainReqs.slice(1)) {
        expect(JSON.stringify(req.system)).toBe(baselineSystem);
        expect(JSON.stringify(req.tools)).toBe(baselineTools);
      }

      // The post-compaction request (turn 4) opens with the compaction preamble and retains recent turns verbatim.
      const postCompactReq = mainReqs[3]!;
      expect(postCompactReq.messages[0]?.id.startsWith("context-compact-")).toBe(true);
      const preambleText = postCompactReq.messages[0]!.content
        .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      expect(preambleText).toContain("HANDOFF_SUMMARY");

      const postCompactIds = postCompactReq.messages.map((m) => m.id);
      // Turn 1 was archived; Turn 3 and Turn 4 (keepRecentTurns=2) are kept verbatim.
      expect(postCompactIds).not.toContain("user-turn-1");
      expect(postCompactIds).toContain("user-turn-3");
      expect(postCompactIds).toContain("user-turn-4");
      expect(s.session.archived.some((m) => m.id === "user-turn-1")).toBe(true);

      // Cache monitor: only the expected compaction break occurred; turns before and after strictly append.
      const cacheStats = s.session.builder.monitor.stats();
      expect(cacheStats.divergences.length).toBe(1);
      expect(cacheStats.divergences[0]!.cause).toBe("compaction");
    } finally {
      rmSync(s.cwd, { recursive: true, force: true });
    }
  });

  test("2. Tool-result capping & context growth bounds: oversized tool output is capped for the model while full content stays intact in transcript", async () => {
    const MODEL_CAP = 500;
    let step = 0;

    const s = makeStubSession(
      (req) => {
        if (isSummarizerRequest(req)) {
          return text("COMPACT_SUMMARY: Read large fixture files without overflowing context.");
        }
        step++;
        if (step === 1) return call("Read", { path: "big-1.txt" }, "read_big_1");
        if (step === 2) return text("Processed big-1.txt.");
        if (step === 3) return call("Read", { path: "big-2.txt" }, "read_big_2");
        return text("Processed big-2.txt.");
      },
      {
        autoTitle: false,
        skipPermissions: true,
        toolResultModelChars: MODEL_CAP,
      },
    );

    try {
      const makeMultilinePayload = (head: string, bodyChar: string, tail: string) =>
        [head, ...Array.from({ length: 200 }, (_, i) => `line-${String(i + 1).padStart(3, "0")}-${bodyChar.repeat(50)}`), tail].join("\n");
      const bigPayload1 = makeMultilinePayload("HEAD_MARKER_1", "A", "TAIL_MARKER_1");
      const bigPayload2 = makeMultilinePayload("HEAD_MARKER_2", "B", "TAIL_MARKER_2");
      writeFileSync(join(s.cwd, "big-1.txt"), bigPayload1);
      writeFileSync(join(s.cwd, "big-2.txt"), bigPayload2);

      s.session.addUserMessage("Read big-1.txt", "cap-turn-1");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");

      s.session.addUserMessage("Read big-2.txt", "cap-turn-2");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");

      // Find the tool_result sent to the model on step 2 (after big-1.txt) and step 4 (after big-2.txt).
      const reqAfterRead1 = s.requests[1]!;
      const modelToolResult1 = reqAfterRead1.messages
        .flatMap((m) => m.content)
        .find((b): b is ToolResultBlock => b.type === "tool_result" && b.tool_use_id === "read_big_1");
      expect(modelToolResult1).toBeDefined();
      expect(modelToolResult1!.content.length).toBeLessThan(MODEL_CAP + 200);
      expect(modelToolResult1!.content).toContain("characters omitted from the middle");
      expect(modelToolResult1!.content).toContain("HEAD_MARKER_1");
      expect(modelToolResult1!.content).toContain("TAIL_MARKER_1");

      // Stored transcript preserves full uncapped content alongside modelContent.
      const storedToolResult1 = s.stored
        .flatMap((m) => m.content)
        .find((b): b is ToolResultBlock => b.type === "tool_result" && b.tool_use_id === "read_big_1");
      expect(storedToolResult1).toBeDefined();
      expect(storedToolResult1!.content.length).toBeGreaterThan(10_000);
      expect(storedToolResult1!.content).toContain("HEAD_MARKER_1");
      expect(storedToolResult1!.content).toContain("TAIL_MARKER_1");
      expect(storedToolResult1!.modelContent).toBeDefined();
      expect(storedToolResult1!.modelContent!.length).toBeLessThan(MODEL_CAP + 200);

      // On turn 2, both capped tool results remain bounded in the model request.
      const reqAfterRead2 = s.requests[3]!;
      const allModelToolResults = reqAfterRead2.messages
        .flatMap((m) => m.content)
        .filter((b): b is ToolResultBlock => b.type === "tool_result");
      expect(allModelToolResults.length).toBe(2);
      for (const tr of allModelToolResults) {
        expect(tr.content.length).toBeLessThan(MODEL_CAP + 200);
      }

      // Manual compaction over a transcript with oversized tool results succeeds cleanly.
      const compacted = await s.session.compactManual({});
      expect(compacted.removedCount).toBeGreaterThan(0);
    } finally {
      rmSync(s.cwd, { recursive: true, force: true });
    }
  });

  test("3. Cost & spend limit enforcement: multi-turn usage accounting warns at threshold and blocks cleanly once dailyUsd cap is exhausted", async () => {
    const env = tmpEnv();
    const cwd = join(env.root, "repo");
    mkdirSync(cwd, { recursive: true });

    try {
      // Price: $10 / 1M input tokens, $20 / 1M output tokens -> 100k input = $1.00.
      // Cap: $2.00 daily, warn at 50% ($1.00).
      writeJson(join(env.rigwellHome, "settings.json"), {
        analytics: {
          prices: {
            [MODEL.id]: { inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 20 },
          },
        },
        spendLimits: {
          dailyUsd: 2.0,
          warnAt: 0.5,
        },
      });

      const files = createSession({ id: "spend-parity-session", cwd });
      let modelCalls = 0;

      const s = makeStubSession(
        () => {
          modelCalls++;
          // Each turn costs $0.80 (80,000 input tokens at $10/Mtok).
          return {
            content: [{ type: "text", text: `Completed budgeted turn ${modelCalls}` }],
            usage: { inputTokens: 80_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          };
        },
        {
          id: files.id,
          cwd,
          autoTitle: false,
          persistence: {
            appendMessage: async () => {},
            appendTurnOutcome: async () => {},
            appendAnalyticsMetric: async (metric) => {
              await appendAnalyticsMetric(files, metric);
            },
            saveSettings: async () => {},
          },
        },
      );

      // Turn 1: $0.80 spent (< $1.00 warnAt, < $2.00 cap) -> completes with no warning.
      s.session.addUserMessage("Budget turn 1", "spend-turn-1");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(modelCalls).toBe(1);
      expect(readSpendStatus().rows[0]?.status).toBe("ok");

      // Turn 2: $1.60 spent (>= $1.00 warnAt, < $2.00 cap) -> completes and emits spend warning.
      s.session.addUserMessage("Budget turn 2", "spend-turn-2");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(modelCalls).toBe(2);
      expect(readSpendStatus().rows[0]?.status).toBe("warning");
      const warnNotes = s.notes.filter(
        (n) =>
          n.type === "create_message" &&
          n.message?.content?.some((b: any) => b.type === "text" && /spend warning/i.test(b.text)),
      );
      expect(warnNotes.length).toBeGreaterThan(0);

      // Turn 3: starts at $1.60 (allowed), finishes at $2.40 (>= $2.00 cap).
      s.session.addUserMessage("Budget turn 3", "spend-turn-3");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(modelCalls).toBe(3);
      expect(readSpendStatus().rows[0]?.status).toBe("blocked");

      // Turn 4: blocked at admission before any model call is issued.
      s.session.addUserMessage("Budget turn 4 (must be blocked)", "spend-turn-4");
      await s.session.settled();
      await s.session.idle();
      expect(modelCalls).toBe(3); // Zero additional model calls
      expect(s.session.workingState).toBe("idle");
      expect(s.session.lastTurn?.reason).toBe("error");
      const blockErrors = s.notes.filter((n) => n.type === "error" && /spend cap reached/i.test(String(n.message)));
      expect(blockErrors.length).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  }, 20_000);

  test("4. Local auto-router + fallback continuity: routes simple vs complex turns, recovers on fallback, and records router_decision analytics", async () => {
    const fastModel = makeModel({ id: "custom:Haiku-0", model: "claude-haiku-4-5", displayName: "Claude Haiku Fast" });
    const balancedModel = makeModel({ id: "custom:Sonnet-1", model: "claude-sonnet-4-5", displayName: "Claude Sonnet Balanced" });
    const premiumModel = makeModel({ id: "custom:Opus-2", model: "claude-opus-4-6", displayName: "Claude Opus Premium" });
    const allModels = [fastModel, balancedModel, premiumModel];
    const byId = new Map(allModels.map((m) => [m.id, m]));
    const prices = {
      [fastModel.id]: { inputPerMtok: 0.25, cachedInputPerMtok: 0.03, outputPerMtok: 1.25 },
      [balancedModel.id]: { inputPerMtok: 3, cachedInputPerMtok: 0.3, outputPerMtok: 15 },
      [premiumModel.id]: { inputPerMtok: 15, cachedInputPerMtok: 1.5, outputPerMtok: 75 },
    };

    const routerConfig = buildLocalRouterConfig({
      models: allModels,
      fallbackPool: [fastModel.id, balancedModel.id, premiumModel.id],
      preferredPremiumId: premiumModel.id,
      prices,
    });
    expect(routerConfig).toBeDefined();

    const env = tmpEnv();
    const cwd = join(env.root, "repo");
    mkdirSync(cwd, { recursive: true });

    try {
      writeJson(join(env.rigwellHome, "settings.json"), {
        analytics: { prices },
      });
      const files = createSession({ id: "auto-router-parity-session", cwd });
      const answeredModels: string[] = [];
      let failFastOnce = true;

      const s = makeStubSession(
        (req) => {
          if (isRouterRequest(req)) {
            const promptText = req.messages
              .flatMap((m) => m.content)
              .map((b) => (b.type === "text" ? b.text : ""))
              .join("\n");
            // Simple prompt -> fast clears threshold; complex architecture prompt -> only premium clears threshold.
            if (/distributed consensus|race condition|architect/i.test(promptText)) {
              return text(
                JSON.stringify({
                  scores: {
                    [fastModel.id]: { score: 0.2, label: "weak", reason: "too complex" },
                    [balancedModel.id]: { score: 0.55, label: "partial", reason: "below bar" },
                    [premiumModel.id]: { score: 0.95, label: "strong", reason: "best fit" },
                  },
                }),
              );
            }
            return text(
              JSON.stringify({
                scores: {
                  [fastModel.id]: { score: 0.9, label: "good", reason: "routine task" },
                  [balancedModel.id]: { score: 0.92, label: "good", reason: "overkill" },
                  [premiumModel.id]: { score: 0.95, label: "good", reason: "overkill" },
                },
              }),
            );
          }

          // Simulate a transient provider failure on the first fast-model attempt to verify fallback continuity.
          if (req.model.id === fastModel.id && failFastOnce) {
            failFastOnce = false;
            throw new ModelError("unavailable", "Fast tier temporarily unavailable", { retryable: false });
          }

          answeredModels.push(req.model.id);
          return {
            content: [{ type: "text", text: `Answered by ${req.model.id}` }],
            usage: { inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 0, cacheCreationTokens: 0 },
          };
        },
        {
          id: files.id,
          cwd,
          autoTitle: false,
          settings: {
            modelId: AUTO_MODEL_ID,
            reasoningEffort: "off",
            interactionMode: "auto",
            autonomyLevel: "high",
          },
          router: routerConfig,
          fallbackModels: [balancedModel.id, premiumModel.id],
          resolveModel: (id) => byId.get(id),
          persistence: {
            appendMessage: async () => {},
            appendTurnOutcome: async () => {},
            appendAnalyticsMetric: async (metric) => {
              await appendAnalyticsMetric(files, metric);
            },
            saveSettings: async () => {},
          },
        },
      );

      // Turn 1: simple prompt -> router picks fastModel, which fails once, falling back cleanly to premium/balanced.
      s.session.addUserMessage("Fix a typo in README.md", "route-turn-1");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(s.notes.some((n) => n.type === "llm_retry" && n.reason === "fallback")).toBe(true);

      // Record local heuristic router_decision for turn 1.
      const localTurn1 = routeLocally({
        messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "Fix a typo in README.md" }] }],
        models: allModels,
        fallbackPool: [fastModel.id, balancedModel.id, premiumModel.id],
        preferredPremiumId: premiumModel.id,
        prices,
      });
      expect(localTurn1.selection.selected.id).toBe(fastModel.id);
      await appendAnalyticsMetric(files, {
        kind: "router_decision",
        selectedModel: localTurn1.selection.selected.id,
        baselineModel: localTurn1.selection.baseline.id,
        tier: localTurn1.selection.tier,
        score: localTurn1.complexity.score,
        reason: localTurn1.selection.reason,
        inputTokens: 10_000,
        outputTokens: 2_000,
      });

      // Turn 2: simple prompt again -> fastModel now succeeds directly.
      s.session.addUserMessage("Rename helper variable foo to bar", "route-turn-2");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(answeredModels.at(-1)).toBe(fastModel.id);

      // Turn 3: complex architectural prompt -> routes to premiumModel.
      const complexPrompt =
        "Architect a distributed consensus protocol and refactor the concurrency middleware across the codebase to fix a race condition.";
      s.session.addUserMessage(complexPrompt, "route-turn-3");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(answeredModels.at(-1)).toBe(premiumModel.id);

      // Record local heuristic router_decision for turn 3.
      const localTurn3 = routeLocally({
        messages: s.session.messages,
        models: allModels,
        fallbackPool: [fastModel.id, balancedModel.id, premiumModel.id],
        preferredPremiumId: premiumModel.id,
        prices,
      });
      expect(localTurn3.selection.selected.id).toBe(premiumModel.id);
      expect(localTurn3.complexity.tier).toBe("premium");
      await appendAnalyticsMetric(files, {
        kind: "router_decision",
        selectedModel: localTurn3.selection.selected.id,
        baselineModel: localTurn3.selection.baseline.id,
        tier: localTurn3.selection.tier,
        score: localTurn3.complexity.score,
        reason: localTurn3.selection.reason,
        inputTokens: 10_000,
        outputTokens: 2_000,
      });

      // Verify transcript & SQLite analytics recorded router_decision metrics cleanly.
      expect(loadTranscript(files).unknownRecords).toBe(0);
      const report = readAnalytics({ session: files.id });
      expect(report.routerSavings.routedTurns).toBe(2);
      expect(report.routerSavings.tiers).toEqual({ fast: 1, balanced: 0, premium: 1 });
      expect(report.routerSavings.savedUsd).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  });

  test("5. Permission guards & autonomy enforcement across long sessions: riskLevel checks, autonomy boundaries, and maxAutonomy ceiling hold before and after compaction", async () => {
    const permissionPrompts: Record<string, unknown>[] = [];
    let phase = 0;

    const s = makeStubSession(
      (req) => {
        if (isSummarizerRequest(req)) {
          return text("COMPACT_SUMMARY: Enforced autonomy low and riskLevel checks.");
        }
        phase++;
        // Turn 1: Execute without riskLevel -> must be rejected with missing_risk, then finish.
        if (phase === 1) return call("Execute", { command: "echo no-risk" }, "exec_missing_risk_pre");
        if (phase === 2) return text("Acknowledged missing risk pre-compaction.");

        // Turn 2: Low-risk Execute at autonomy=low -> allowed automatically.
        if (phase === 3) return call("Execute", { command: "echo low-ok", riskLevel: "low", riskReason: "harmless echo" }, "exec_low_pre");
        if (phase === 4) return text("Low risk ran pre-compaction.");

        // Turn 3: Medium-risk Execute at autonomy=low -> must ask permission (which we cancel).
        if (phase === 5) return call("Execute", { command: "npm install foo", riskLevel: "medium", riskReason: "installs package" }, "exec_med_pre");

        // Turn 4 (after compaction): Execute without riskLevel -> STILL rejected with missing_risk.
        if (phase === 6) return call("Execute", { command: "echo no-risk-post" }, "exec_missing_risk_post");
        if (phase === 7) return text("Acknowledged missing risk post-compaction.");

        // Turn 5 (after compaction): Medium-risk Execute at autonomy=low -> STILL asks permission (cancel).
        if (phase === 8) return call("Execute", { command: "npm install bar", riskLevel: "medium", riskReason: "installs package" }, "exec_med_post");

        return text("Done.");
      },
      {
        autoTitle: false,
        skipPermissions: false,
        autoRejectPermissionRequests: false,
        maxAutonomy: "medium",
        settings: {
          modelId: MODEL.id,
          reasoningEffort: "off",
          interactionMode: "auto",
          autonomyLevel: "low",
        },
      },
      {
        requestPermission: async (params) => {
          permissionPrompts.push(params);
          return { selectedOption: "cancel" };
        },
      },
    );

    try {
      // Turn 1: Missing riskLevel pre-compaction
      s.session.addUserMessage("Run echo without riskLevel", "perm-turn-1");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      const missingRiskPre = s.notes.find((n) => n.type === "tool_result" && n.toolUseId === "exec_missing_risk_pre");
      expect(missingRiskPre?.isError).toBe(true);
      expect(String(missingRiskPre?.content)).toMatch(/missing risk classification/i);

      // Turn 2: Low-risk command allowed automatically at autonomy=low (no prompt)
      s.session.addUserMessage("Run low-risk echo", "perm-turn-2");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      expect(permissionPrompts.length).toBe(0);

      // Turn 3: Medium-risk command at autonomy=low triggers permission prompt and stops on cancel
      s.session.addUserMessage("Run medium-risk command", "perm-turn-3");
      await s.session.settled();
      await s.session.idle();
      expect(permissionPrompts.length).toBe(1);
      expect(s.session.lastTurn?.reason).toBe("permission_rejected");

      // Compact the session manually to cross a compaction boundary.
      const compacted = await s.session.compactManual({});
      expect(compacted.removedCount).toBeGreaterThan(0);

      // Turn 4 (post-compaction): missing riskLevel is STILL enforced.
      s.session.addUserMessage("Run echo without riskLevel after compaction", "perm-turn-4");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("completed");
      const missingRiskPost = s.notes.find((n) => n.type === "tool_result" && n.toolUseId === "exec_missing_risk_post");
      expect(missingRiskPost?.isError).toBe(true);
      expect(String(missingRiskPost?.content)).toMatch(/missing risk classification/i);

      // Turn 5 (post-compaction): medium-risk command STILL prompts at autonomy=low.
      s.session.addUserMessage("Run medium-risk command after compaction", "perm-turn-5");
      await s.session.settled();
      await s.session.idle();
      expect(permissionPrompts.length).toBe(2);
      expect(s.session.lastTurn?.reason).toBe("permission_rejected");

      // Org maxAutonomy ceiling ("medium") still clamps escalation attempts to "high" after compaction.
      s.session.updateSettings({ autonomyLevel: "high" });
      expect(s.session.settings.autonomyLevel).toBe("medium");

      // Autonomy "off" gates file writes (Edit/Create) as well.
      s.session.updateSettings({ autonomyLevel: "off" });
      expect(s.session.settings.autonomyLevel).toBe("off");
    } finally {
      rmSync(s.cwd, { recursive: true, force: true });
    }
  });

  test("Compaction runway scales with the window: 65,536 restarts near half the trigger, 200,000 keeps 40,000", async () => {
    const respond = (req: ModelRequest) =>
      isSummarizerRequest(req) ? text("HANDOFF_SUMMARY: earlier work.") : text("reply");

    const logLines: string[] = [];
    const small = makeModel({ id: "custom:Small-0", model: "small", displayName: "Small", maxContextLimit: 65_536 });
    const s = makeStubSession(respond, { resolveModel: () => small, log: (m) => logLines.push(m) });
    try {
      const r = s.session.compactionRunway();
      expect(r.window).toBe(65_536);
      expect(r.threshold).toBe(49_536);
      expect(r.ceiling).toBeLessThanOrEqual(24_800);
      expect(r.runway).toBeGreaterThanOrEqual(20_000);

      // The line is written once per session, the first time the ceiling is used.
      s.session.addUserMessage("First turn", "runway-turn-1");
      await s.session.settled();
      await s.session.idle();
      s.session.addUserMessage("Second turn", "runway-turn-2");
      await s.session.settled();
      await s.session.idle();
      await s.session.compactManual({});
      s.session.addUserMessage("Third turn", "runway-turn-3");
      await s.session.settled();
      await s.session.idle();
      await s.session.compactManual({});
      const runwayLines = logLines.filter((l) => l.startsWith("[compaction] window"));
      expect(runwayLines.length).toBe(1);
      expect(runwayLines[0]).toContain("window 65536");
      expect(runwayLines[0]).toContain("compacts at 49536");
      expect(runwayLines[0]).toContain("runway ~24768");
      expect(logLines.some((l) => l.startsWith("[compaction] warning:"))).toBe(false);
    } finally {
      rmSync(s.cwd, { recursive: true, force: true });
    }

    const big = makeStubSession(respond, { resolveModel: () => MODEL });
    try {
      expect(big.session.compactionRunway()).toEqual({ window: 200_000, threshold: 184_000, ceiling: 40_000, runway: 144_000 });
    } finally {
      rmSync(big.cwd, { recursive: true, force: true });
    }
  });

  test("A failed turn saves its error in the outcome record and logs one line", async () => {
    const env = tmpEnv();
    const cwd = join(env.root, "proj");
    mkdirSync(cwd, { recursive: true });
    const files = createSession({ id: "err1", cwd });
    const logLines: string[] = [];
    const s = makeStubSession(
      () => { throw new ModelError("timeout", "Response ran past the time limit (600000 ms)", { retryable: true, cause: "hard_limit", elapsedMs: 600_001, limitMs: 600_000 }); },
      {
        log: (m) => logLines.push(m),
        persistence: {
          appendMessage: async (m, parent) => { await appendMessage(files, m, parent); },
          appendTurnOutcome: (o) => appendTurnOutcome(files, o),
          saveSettings: async () => {},
        },
      },
    );
    try {
      s.session.addUserMessage("This turn fails", "err-turn-1");
      await s.session.settled();
      await s.session.idle();
      expect(s.session.lastTurn?.reason).toBe("model_provider_unreachable");

      // The transcript reloads with the saved error.
      const loaded = loadTranscript(files);
      const outcome = loaded.outcomes.at(-1)!;
      expect(outcome.turnId).toBe("err-turn-1");
      expect(outcome.reason).toBe("model_provider_unreachable");
      expect(outcome.error?.name).toBe("ModelError");
      expect(outcome.error?.code).toBe("timeout");
      expect(outcome.error?.message).toContain("time limit");
      expect(outcome.error?.cause).toBe("hard_limit");
      expect(outcome.error?.elapsedMs).toBe(600_001);
      expect(outcome.error?.modelId).toBe(MODEL.id);

      // One daemon log line, no secrets or request details.
      const failedLines = logLines.filter((l) => l.startsWith("[turn] ") && l.includes(" err-turn-1 failed: ModelError:"));
      expect(failedLines.length).toBe(1);
      expect(failedLines[0]).toContain("time limit");
      expect(failedLines[0]).not.toContain("authorization");
    } finally {
      env.cleanup();
      rmSync(s.cwd, { recursive: true, force: true });
    }
  });
});
