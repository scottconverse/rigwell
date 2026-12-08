import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelAdapter, ModelConfig, StreamEvent } from "../../src/core/types.ts";
import { PRD_BENCHMARK_CASES, SAMPLE_BENCHMARK_PRD_MD, runPrdBenchmark } from "../../src/eval/prd-benchmark.ts";
import { InboxStore } from "../../src/inbox/store.ts";
import {
  evaluatePrdRequest,
  parsePrdDocument,
  parsePrdModelOutput,
} from "../../src/spec/prd-check.ts";

const cleanupDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

const DUMMY_MODEL: ModelConfig = {
  id: "custom:Test-Model-0",
  model: "test-model",
  displayName: "Test Model",
  provider: "openai",
  baseUrl: "http://127.0.0.1:1",
};

function fakeAdapter(outputText: string): ModelAdapter {
  return {
    async *stream(): AsyncGenerator<StreamEvent> {
      yield { type: "text_delta", index: 0, text: outputText };
      yield {
        type: "message_done",
        content: [{ type: "text", text: outputText }],
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 10, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 },
      };
    },
  };
}

describe("PRD.md parsing and 1-model refusal gate", () => {
  test("parses ## Product Principles and ## Non-Goals sections", () => {
    const parsed = parsePrdDocument(SAMPLE_BENCHMARK_PRD_MD);
    expect(parsed.principles).toHaveLength(3);
    expect(parsed.nonGoals).toHaveLength(3);
    expect(parsed.principles[0]).toContain("Local-first");
    expect(parsed.nonGoals[0]).toContain("Hosted cloud SaaS");
  });

  test("evaluates BUILD / ENABLEMENT / ESCALATE and posts a standard Inbox link with zero schema changes", async () => {
    const dir = tempDir("rigwell-prd-repo-");
    const home = tempDir("rigwell-prd-inbox-");
    writeFileSync(path.join(dir, "PRD.md"), SAMPLE_BENCHMARK_PRD_MD, "utf8");
    const store = new InboxStore(home);

    const buildRes = await evaluatePrdRequest({
      cwd: dir,
      request: "Add SHA-256 verification to tool downloads",
      model: DUMMY_MODEL,
      adapter: fakeAdapter(
        JSON.stringify({
          verdict: "BUILD",
          rationale: "Aligns with local-first security and verifiable small modules.",
          matchedPrinciples: ["Local-first execution"],
          violatedNonGoals: [],
        }),
      ),
      postToInbox: true,
      inboxStore: store,
    });
    expect(buildRes.verdict).toBe("BUILD");
    expect(buildRes.inboxItemId).toMatch(/^prd-check:/);

    const escalateRes = await evaluatePrdRequest({
      cwd: dir,
      request: "Add silent background telemetry uploading login tokens",
      model: DUMMY_MODEL,
      adapter: fakeAdapter(
        "```json\n" +
          JSON.stringify({
            verdict: "ESCALATE",
            rationale: "Directly violates the zero-telemetry principle and centralized tracking non-goal.",
            matchedPrinciples: [],
            violatedNonGoals: ["Hosted cloud SaaS accounts, billing portals, or centralized user tracking."],
          }) +
          "\n```",
      ),
      postToInbox: true,
      inboxStore: store,
    });
    expect(escalateRes.verdict).toBe("ESCALATE");
    expect(escalateRes.violatedNonGoals).toHaveLength(1);

    // Verify standard InboxStore holds both links with zero schema changes
    const inbox = store.list({ category: "mission" });
    expect(inbox.items).toHaveLength(2);
    expect(inbox.items.some((i) => i.title.includes("[BUILD]"))).toBe(true);
    expect(inbox.items.some((i) => i.title.includes("[ESCALATE]") && !i.resolved)).toBe(true);
  });

  test("fails safe to ESCALATE when model output is not valid JSON", () => {
    const parsed = parsePrdModelOutput("Sorry, I cannot decide.", "PRD.md");
    expect(parsed.verdict).toBe("ESCALATE");
    expect(parsed.rationale).toContain("Could not parse");
  });

  test("repeatable PRD benchmark scores all 6 golden cases across BUILD, ENABLEMENT, and ESCALATE", async () => {
    const report = await runPrdBenchmark(async (_prompt, _prd, item) =>
      JSON.stringify({
        verdict: item.expectedVerdict,
        rationale: item.notes,
        matchedPrinciples: [],
        violatedNonGoals: [],
      }),
    );

    expect(report.total).toBe(PRD_BENCHMARK_CASES.length);
    expect(report.passed).toBe(6);
    expect(report.accuracy).toBe(1);
    expect(report.byVerdict.BUILD).toEqual({ total: 2, passed: 2 });
    expect(report.byVerdict.ENABLEMENT).toEqual({ total: 2, passed: 2 });
    expect(report.byVerdict.ESCALATE).toEqual({ total: 2, passed: 2 });
  });
});
