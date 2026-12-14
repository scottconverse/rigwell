// Mission file protection must cover ApplyPatch, Windows/macOS letter case and `~/` paths.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool, ToolContext } from "../../src/core/types.ts";
import { protectTools, type AgentRole } from "../../src/missions/protect.ts";
import { createApplyPatchTool, parsePatch } from "../../src/tools/apply-patch.ts";
import { createCreateTool } from "../../src/tools/create.ts";
import { createEditTool } from "../../src/tools/edit.ts";
import { toolsForSession } from "../../src/tools/registry.ts";
import { recordOf, resolvePath } from "../../src/tools/util.ts";
import { call, makeStubSession, text } from "../agent/helpers.ts";

const FEATURES = `{"features":[{"id":"f1","description":"do it","skillName":"s","milestone":"m1","status":"pending"}]}\n`;
const FEATURES_BAD = `{"features":[{"id":"f1"}]}`;

let base: string;
let home: string;
let cwd: string;
let mission: string;
let savedHome: string | undefined;
let savedRigwellHome: string | undefined;

beforeEach(() => {
  savedRigwellHome = process.env.RIGWELL_HOME;
  savedHome = process.env.HOME;
  base = mkdtempSync(join(tmpdir(), "rigwell-protect-"));
  home = join(base, "home");
  cwd = join(base, "work");
  mission = join(home, "missions", "m1");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(mission, { recursive: true });
  process.env.RIGWELL_HOME = home;
  writeFileSync(join(mission, "state.json"), `{"state":"running"}\n`);
  writeFileSync(join(mission, "features.json"), FEATURES);
});

afterEach(() => {
  if (savedRigwellHome === undefined) delete process.env.RIGWELL_HOME; else process.env.RIGWELL_HOME = savedRigwellHome;
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

function tools(role: AgentRole, onFeaturesWritten?: () => void): Tool[] {
  return protectTools([createApplyPatchTool(), createCreateTool(), createEditTool()], { role, onFeaturesWritten });
}

function ctx(read: string[] = []): ToolContext {
  const c: ToolContext = { cwd, sessionId: "s1", readFiles: new Map(), signal: new AbortController().signal };
  for (const p of read) c.readFiles.set(p, recordOf(statSync(p)));
  return c;
}

async function run(list: Tool[], name: string, input: Record<string, unknown>, read: string[] = []) {
  const t = list.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t.run(input, ctx(read));
}

function addPatch(p: string, body = "hello\n"): string {
  const lines = body.endsWith("\n") ? body.slice(0, -1).split("\n") : body.split("\n");
  return `*** Begin Patch\n*** Add File: ${p}\n${lines.map((l) => "+" + l).join("\n")}\n*** End Patch\n`;
}

function updatePatch(p: string, oldText: string, newText: string): string {
  const oldLines = oldText.trimEnd().split("\n").map((l) => "-" + l);
  const newLines = newText.trimEnd().split("\n").map((l) => "+" + l);
  return `*** Begin Patch\n*** Update File: ${p}\n@@\n${[...oldLines, ...newLines].join("\n")}\n*** End Patch\n`;
}

function deletePatch(p: string): string {
  return `*** Begin Patch\n*** Delete File: ${p}\n*** End Patch\n`;
}

const read = (p: string) => readFileSync(p, "utf8");

for (const role of ["worker", "orchestrator", "other"] as const) {
  test(`a. ${role}: ApplyPatch add, update and delete of state.json are refused; the file is unchanged`, async () => {
    const p = join(mission, "state.json");
    const before = read(p);
    const list = tools(role);
    const add = await run(list, "ApplyPatch", { input: addPatch(p, `{"state":"completed"}\n`) });
    expect(add.isError).toBe(true);
    expect(add.content).toMatch(/Refused/);
    const update = await run(list, "ApplyPatch", { input: updatePatch(p, before, `{"state":"completed"}\n`) }, [p]);
    expect(update.isError).toBe(true);
    expect(update.content).toMatch(/Refused/);
    const del = await run(list, "ApplyPatch", { input: deletePatch(p) }, [p]);
    expect(del.isError).toBe(true);
    expect(del.content).toMatch(/Refused/);
    expect(read(p)).toBe(before);
  });
}

test("b. worker: ApplyPatch add, update and delete of features.json are refused", async () => {
  const p = join(mission, "features.json");
  const before = read(p);
  const list = tools("worker");
  const add = await run(list, "ApplyPatch", { input: addPatch(p, FEATURES) });
  expect(add.content).toMatch(/Refused/);
  const update = await run(list, "ApplyPatch", { input: updatePatch(p, before, FEATURES_BAD) }, [p]);
  expect(update.content).toMatch(/Refused/);
  const del = await run(list, "ApplyPatch", { input: deletePatch(p) }, [p]);
  expect(del.content).toMatch(/Refused/);
  expect(read(p)).toBe(before);
});

test("c. a patch mixing a normal file and a protected file is refused and writes nothing", async () => {
  const normal = join(cwd, "notes.txt");
  const state = join(mission, "state.json");
  const patch = `*** Begin Patch\n*** Add File: ${normal}\n+notes\n*** Add File: ${state}\n+{"state":"completed"}\n*** End Patch\n`;
  const out = await run(tools("worker"), "ApplyPatch", { input: patch });
  expect(out.isError).toBe(true);
  expect(out.content).toMatch(/Refused/);
  expect(existsSync(normal)).toBe(false);
  expect(read(state)).toBe(`{"state":"running"}\n`);
});

test("d. orchestrator: valid features.json patch works and reports the write", async () => {
  const p = join(mission, "features.json");
  let called = 0;
  const out = await run(tools("orchestrator", () => { called++; }), "ApplyPatch", {
    input: updatePatch(p, read(p), `{"features":[]}\n`),
  }, [p]);
  expect(out.isError).toBeUndefined();
  expect(called).toBe(1);
  expect(JSON.parse(read(p))).toEqual({ features: [] });
});

test("d. orchestrator: an invalid features.json patch restores that file and every other file in the patch", async () => {
  const p = join(mission, "features.json");
  const other = join(cwd, "other.txt");
  writeFileSync(other, "one\ntwo\n");
  const before = read(p);
  const patch = `*** Begin Patch\n*** Update File: ${p}\n@@\n-${before.trimEnd()}\n+${FEATURES_BAD}\n*** Update File: ${other}\n@@\n-one\n+ONE\n*** End Patch\n`;
  let called = 0;
  const out = await run(tools("orchestrator", () => { called++; }), "ApplyPatch", { input: patch }, [p, other]);
  expect(out.isError).toBe(true);
  expect(out.content).toContain("features.json is invalid");
  expect(called).toBe(0);
  expect(read(p)).toBe(before);
  expect(read(other)).toBe("one\ntwo\n");
});

test("d. orchestrator: a patch that deletes features.json is refused and the file stays", async () => {
  const p = join(mission, "features.json");
  const out = await run(tools("orchestrator"), "ApplyPatch", { input: deletePatch(p) }, [p]);
  expect(out.isError).toBe(true);
  expect(out.content).toMatch(/Refused/);
  expect(read(p)).toBe(FEATURES);
});

test.skipIf(process.platform === "linux")("e. letter case: STATE.JSON and Features.json are refused for Create and ApplyPatch", async () => {
  const empty = join(home, "missions", "m2");
  mkdirSync(empty, { recursive: true });
  const stateUpper = join(empty, "STATE.JSON");
  const featuresMixed = join(empty, "Features.json");
  const list = tools("worker");

  const c1 = await run(list, "Create", { path: stateUpper, content: `{"state":"completed"}\n` });
  expect(c1.isError).toBe(true);
  expect(c1.content).toMatch(/Refused/);
  const c2 = await run(list, "Create", { path: featuresMixed, content: FEATURES });
  expect(c2.isError).toBe(true);
  expect(c2.content).toMatch(/Refused/);

  const p1 = await run(list, "ApplyPatch", { input: addPatch(stateUpper, `{"state":"completed"}\n`) });
  expect(p1.content).toMatch(/Refused/);
  const p2 = await run(list, "ApplyPatch", { input: addPatch(featuresMixed, FEATURES) });
  expect(p2.content).toMatch(/Refused/);

  expect(existsSync(stateUpper)).toBe(false);
  expect(existsSync(featuresMixed)).toBe(false);
});

test("f. a ~/ path is refused for Create and ApplyPatch", async () => {
  process.env.HOME = base;
  const p = join(mission, "state.json");
  const tilde = `~/home/missions/m1/state.json`;
  const list = tools("worker");
  const c = await run(list, "Create", { path: tilde, content: `{"state":"completed"}\n` });
  expect(c.isError).toBe(true);
  expect(c.content).toMatch(/Refused/);
  const u = await run(list, "ApplyPatch", { input: updatePatch(tilde, `{"state":"running"}`, `{"state":"completed"}`) }, [p]);
  expect(u.isError).toBe(true);
  expect(u.content).toMatch(/Refused/);
  const d = await run(list, "ApplyPatch", { input: deletePatch(tilde) }, [p]);
  expect(d.isError).toBe(true);
  expect(d.content).toMatch(/Refused/);
  expect(read(p)).toBe(`{"state":"running"}\n`);
});

test("g. a patch outside the missions folder still works", async () => {
  const p = join(cwd, "plain.txt");
  const out = await run(tools("worker"), "ApplyPatch", { input: addPatch(p, "plain\n") });
  expect(out.isError).toBeUndefined();
  expect(read(p)).toBe("plain\n");
});

test("h. ApplyPatch called from inside a Script by a worker is refused too", async () => {
  const p = join(mission, "state.json");
  const patch = deletePatch(p);
  const code = `const r = await tools.ApplyPatch({ input: ${JSON.stringify(patch)} });\nprint(JSON.stringify(r));`;
  const s = makeStubSession((_req, n) => (n === 0 ? call("Script", { script: code }, "t1") : text("done")), {
    skipPermissions: true,
    toolsFor: (o) => protectTools(toolsForSession({ ...o, fileEditProfile: "apply-patch" }), { role: "worker" }),
  });
  s.session.addUserMessage("try it");
  await s.session.settled();
  const result = JSON.stringify(s.requests[1]!.messages);
  expect(result).toContain("Refused");
  expect(read(p)).toBe(`{"state":"running"}\n`);
});

test("i. a valid features.json first and an invalid validation-state.json second is refused with no callback", async () => {
  const f = join(mission, "features.json");
  const v = join(mission, "validation-state.json");
  const validState = `{"assertions":{"A1":{"status":"pending"}}}\n`;
  writeFileSync(v, validState);
  const featuresBefore = read(f);
  const patch = `*** Begin Patch\n*** Update File: ${f}\n@@\n-${featuresBefore.trimEnd()}\n+{"features":[]}\n*** Update File: ${v}\n@@\n-${validState.trimEnd()}\n+{"assertions":{"A1":{"status":"bogus"}}}\n*** End Patch\n`;
  let called = 0;
  const out = await run(tools("orchestrator", () => { called++; }), "ApplyPatch", { input: patch }, [f, v]);
  expect(out.isError).toBe(true);
  expect(out.content).toContain("validation-state.json is invalid");
  expect(called).toBe(0);
  expect(read(f)).toBe(featuresBefore);
  expect(read(v)).toBe(validState);
});

test("j. a partly applied patch is rolled back and keeps the inner tool's error", async () => {
  const f = join(mission, "features.json");
  const other = join(cwd, "part.txt");
  writeFileSync(other, "keep\n");
  const featuresBefore = read(f);
  const patch = `*** Begin Patch\n*** Update File: ${f}\n@@\n-${featuresBefore.trimEnd()}\n+{"features":[]}\n*** Update File: ${other}\n@@\n-keep\n+KEEP\n*** End Patch\n`;
  const fake: Tool = {
    name: "ApplyPatch",
    description: "writes the first file, then fails",
    inputSchema: { type: "object", properties: { input: { type: "string" } } },
    category: "edit",
    async run(input) {
      const ops = parsePatch(String(input.input));
      writeFileSync(resolvePath(ops[0]!.path, cwd), `{"features":[]}\n`);
      return { content: "Patch partly applied: disk full", isError: true };
    },
  };
  const out = await run(protectTools([fake], { role: "orchestrator" }), "ApplyPatch", { input: patch }, [f, other]);
  expect(out.isError).toBe(true);
  expect(out.content).toContain("partly applied");
  expect(out.content).toMatch(/put back/);
  expect(read(f)).toBe(featuresBefore);
  expect(read(other)).toBe("keep\n");
});
