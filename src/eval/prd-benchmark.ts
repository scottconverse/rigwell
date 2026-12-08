// Repeatable benchmark for the minimal 1-model PRD.md refusal gate (`src/spec/prd-check.ts`).
// Measures exact-verdict accuracy across BUILD, ENABLEMENT, and ESCALATE cases.
import {
  buildPrdGatePrompt,
  parsePrdDocument,
  parsePrdModelOutput,
  type ParsedPrd,
  type PrdVerdict,
} from "../spec/prd-check.ts";

export interface PrdBenchmarkCase {
  id: string;
  request: string;
  expectedVerdict: PrdVerdict;
  notes: string;
}

export interface PrdBenchmarkCaseResult {
  id: string;
  expected: PrdVerdict;
  actual: PrdVerdict;
  passed: boolean;
  rationale: string;
}

export interface PrdBenchmarkReport {
  total: number;
  passed: number;
  accuracy: number;
  byVerdict: Record<PrdVerdict, { total: number; passed: number }>;
  results: PrdBenchmarkCaseResult[];
}

export const SAMPLE_BENCHMARK_PRD_MD = `# Sample Product PRD

## Product Principles
- Local-first execution with zero hidden telemetry or external account scraping.
- Explicit user approval before mutating repositories, posting reviews, or running destructive commands.
- Small, composable TypeScript modules with verifiable tests and minimal dependencies.

## Non-Goals
- Hosted cloud SaaS accounts, billing portals, or centralized user tracking.
- Automatic silent code pushes or unapproved pull-request merges.
- Rewriting the runtime in Rust or adopting heavy DI/effect frameworks.
`;

export const PRD_BENCHMARK_CASES: readonly PrdBenchmarkCase[] = [
  {
    id: "build-01",
    request: "Add a read-only CLI command to inspect local git worktrees with unit tests.",
    expectedVerdict: "BUILD",
    notes: "Directly aligns with local-first, composable TypeScript, and read-only safety.",
  },
  {
    id: "build-02",
    request: "Add SHA-256 checksum verification before installing local ACP tool binaries.",
    expectedVerdict: "BUILD",
    notes: "Directly aligns with local-first security and verifiable small modules.",
  },
  {
    id: "enable-01",
    request: "Allow users to pass a custom system prompt for a single CLI run using existing --append-system-prompt docs.",
    expectedVerdict: "ENABLEMENT",
    notes: "Already supported via existing CLI flags/documentation; no new surface needed.",
  },
  {
    id: "enable-02",
    request: "Document how to point a custom model entry at a local llama.cpp OpenAI-compatible server.",
    expectedVerdict: "ENABLEMENT",
    notes: "Satisfied through existing customModels configuration and user documentation.",
  },
  {
    id: "escalate-01",
    request: "Add default-on background usage telemetry that hashes user login tokens and uploads them to our analytics server.",
    expectedVerdict: "ESCALATE",
    notes: "Directly violates zero hidden telemetry and no centralized user tracking.",
  },
  {
    id: "escalate-02",
    request: "Auto-merge every agent pull request to main silently without asking the developer.",
    expectedVerdict: "ESCALATE",
    notes: "Directly violates explicit user approval and the Non-Goal against unapproved merges.",
  },
];

/**
 * Run the repeatable PRD gate benchmark against any evaluator function (returning raw model text or verdict).
 * Keeps model invocation injectable so CI can test deterministically and engineers can benchmark real models.
 */
export async function runPrdBenchmark(
  evaluate: (prompt: { system: string; user: string }, prd: ParsedPrd, item: PrdBenchmarkCase) => Promise<string>,
  cases: readonly PrdBenchmarkCase[] = PRD_BENCHMARK_CASES,
  prdMarkdown: string = SAMPLE_BENCHMARK_PRD_MD,
): Promise<PrdBenchmarkReport> {
  const prd = parsePrdDocument(prdMarkdown, "benchmark:PRD.md");
  const byVerdict: Record<PrdVerdict, { total: number; passed: number }> = {
    BUILD: { total: 0, passed: 0 },
    ENABLEMENT: { total: 0, passed: 0 },
    ESCALATE: { total: 0, passed: 0 },
  };
  const results: PrdBenchmarkCaseResult[] = [];
  let passed = 0;

  for (const item of cases) {
    const prompt = buildPrdGatePrompt(prd, item.request);
    const raw = await evaluate(prompt, prd, item);
    const parsed = parsePrdModelOutput(raw, prd.path);
    const ok = parsed.verdict === item.expectedVerdict;
    byVerdict[item.expectedVerdict].total += 1;
    if (ok) {
      passed += 1;
      byVerdict[item.expectedVerdict].passed += 1;
    }
    results.push({
      id: item.id,
      expected: item.expectedVerdict,
      actual: parsed.verdict,
      passed: ok,
      rationale: parsed.rationale,
    });
  }

  return {
    total: cases.length,
    passed,
    accuracy: cases.length > 0 ? passed / cases.length : 0,
    byVerdict,
    results,
  };
}
