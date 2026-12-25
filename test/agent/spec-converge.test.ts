// Spec convergence: the handoff session records how the finished work compares with the approved plan.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { convergenceFileName, saveConvergence } from "../../src/agent/extra-tools.ts";
import { handoffBrief, type SpecHandoff } from "../../src/agent/handoff.ts";
import { call, makeStubSession, text } from "./helpers.ts";

const handoff = (over: Partial<SpecHandoff> = {}): SpecHandoff => ({
  id: crypto.randomUUID(), plan: "# Plan\n1. fix the greeting", title: "Fix greet",
  specPath: "/x/2026-12-18-fix-greet.md", autonomyLevel: "medium", cwd: "/x", fromSessionId: "old",
  createdAt: new Date().toISOString(), ...over,
});

test("convergence sits beside the spec and records the verdict", () => {
  expect(convergenceFileName("Fix greet", "/x/2026-12-18-fix-greet.md", new Date("2026-12-19T00:00:00Z"))).toBe("2026-12-18-fix-greet-convergence.md");
  expect(convergenceFileName("Fix greet", undefined, new Date("2026-12-19T00:00:00Z"))).toBe("2026-12-19-fix-greet-convergence.md");
  const dir = mkdtempSync(path.join(tmpdir(), "rigwell-converge-"));
  const target = saveConvergence(dir, "2026-12-18-fix-greet-convergence.md", "Fix greet", "gaps", "- The greeting still says hi");
  const body = readFileSync(target, "utf8");
  expect(body).toContain("# Convergence: Fix greet");
  expect(body).toContain("Status: **Gaps remain**");
  expect(body).toContain("- The greeting still says hi");
});

test("the handoff brief requires a convergence call", () => {
  expect(handoffBrief(handoff())).toContain("call Converge");
});

test("Converge is offered only in a session that started from a spec handoff", () => {
  const withSpec = makeStubSession(() => text("ok"), { specContext: { title: "Fix greet", path: "/x/2026-12-18-fix-greet.md" } });
  expect(withSpec.session.tools().map((t) => t.name)).toContain("Converge");
  const plain = makeStubSession(() => text("ok"));
  expect(plain.session.tools().map((t) => t.name)).not.toContain("Converge");
});

test("gaps are saved and the model is sent back to close them", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rigwell-converge-"));
  const { session, requests } = makeStubSession((_r, n) => n === 0
    ? call("Converge", { status: "gaps", report: "- The greeting still says hi" })
    : text("done"), { cwd: dir, specContext: { title: "Fix greet", path: path.join(dir, "specs", "2026-12-18-fix-greet.md") } });
  session.addUserMessage("carry out the plan");
  await session.idle();
  const target = path.join(dir, "specs", "2026-12-18-fix-greet-convergence.md");
  expect(existsSync(target)).toBe(true);
  expect(readFileSync(target, "utf8")).toContain("Status: **Gaps remain**");
  expect(JSON.stringify(requests[1])).toContain("Do not report the work as done");
});

test("the report is written beside a spec that lives outside the save folder", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rigwell-spec-"));
  const spec = path.join(dir, "2026-12-18-fix-greet.md");
  writeFileSync(spec, "# Fix greet\n");
  const { session } = makeStubSession((_r, n) => n === 0
    ? call("Converge", { status: "converged", report: "- Fixed and verified" })
    : text("done"), { specContext: { title: "Fix greet", path: spec } });
  session.addUserMessage("go");
  await session.idle();
  expect(existsSync(path.join(dir, "2026-12-18-fix-greet-convergence.md"))).toBe(true);
});

test("a converged verdict is saved and lets the model report the work as done", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rigwell-converge-"));
  const { session, requests } = makeStubSession((_r, n) => n === 0
    ? call("Converge", { status: "converged", report: "The greeting is fixed; the test passes." })
    : text("done"), { cwd: dir, specContext: { title: "Fix greet", path: path.join(dir, "specs", "2026-12-18-fix-greet.md") } });
  session.addUserMessage("carry out the plan");
  await session.idle();
  const target = path.join(dir, "specs", "2026-12-18-fix-greet-convergence.md");
  expect(readFileSync(target, "utf8")).toContain("Status: **Converged**");
  expect(JSON.stringify(requests[1])).toContain("can report the work as done");
});

test("approving a spec in this session unlocks Converge here too", async () => {
  const { session, requests, cwd } = makeStubSession((_r, n) => {
    if (n === 0) return call("ExitSpecMode", { title: "Fix greet", plan: "# Plan\n1. fix it" });
    if (n === 1) return call("Converge", { status: "converged", report: "1. fixed it; the test passes." });
    return text("done");
  }, {
    settings: { modelId: "custom:Stub-0", reasoningEffort: "off", interactionMode: "spec", autonomyLevel: "off" },
    autoRejectPermissionRequests: false,
  });
  (session as any).host.requestPermission = async () => ({ selectedOption: "proceed_auto_run_medium" });
  session.addUserMessage("plan it");
  await session.idle();
  expect(requests[1]!.tools.map((t) => t.name)).toContain("Converge");
  const docs = path.join(cwd, ".rigwell", "docs");
  const convergence = readdirSync(docs).find((f) => f.endsWith("-convergence.md"));
  expect(convergence).toBeTruthy();
  expect(readFileSync(path.join(docs, convergence!), "utf8")).toContain("Status: **Converged**");
});

test("an invalid verdict is refused and writes nothing", async () => {
  const { session, requests, cwd } = makeStubSession((_r, n) => n === 0
    ? call("Converge", { status: "done", report: "x" })
    : text("ok"), { specContext: { title: "Fix greet" } });
  session.addUserMessage("carry out the plan");
  await session.idle();
  expect(JSON.stringify(requests[1])).toContain("status is required");
  expect(existsSync(path.join(cwd, ".rigwell", "docs"))).toBe(false);
});
