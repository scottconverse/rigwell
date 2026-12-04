import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPrLayerManifest, classifyFileLayer } from "../../src/review/layers.ts";
import { detectMovedCode, detectMovedCodeFromDiff, movedAnnotationKey } from "../../src/review/moved-code.ts";
import { ReviewService, type EnrichedReviewSnapshot } from "../../src/review/service.ts";
import { makeGitRepo, sh } from "../worktree/util.ts";

describe("moved-code diff detection", () => {
  test("detects cross-file exact moves with whitespace normalization and tags annotations", () => {
    const diff = [
      "diff --git a/src/old.ts b/src/old.ts",
      "--- a/src/old.ts",
      "+++ b/src/old.ts",
      "@@ -10,6 +10,1 @@",
      " export function keep() {}",
      "-function computeScore(items: number[]) {",
      "-  const total = items.reduce((a, b) => a + b, 0);",
      "-  const average = total / Math.max(1, items.length);",
      "-  return Math.round(average * 100) / 100;",
      "-}",
      "diff --git a/src/new.ts b/src/new.ts",
      "--- a/src/new.ts",
      "+++ b/src/new.ts",
      "@@ -1,1 +1,6 @@",
      " // moved helper",
      "+  function computeScore(items: number[]) {",
      "+    const total = items.reduce((a, b) => a + b, 0);",
      "+    const average = total / Math.max(1, items.length);",
      "+    return Math.round(average * 100) / 100;",
      "+  }",
    ].join("\n");

    const result = detectMovedCodeFromDiff(diff);
    expect(result.blocks.length).toBe(1);
    const block = result.blocks[0]!;
    expect(block.moveGroupId).toBe("move-1");
    expect(block.classification).toBe("exact");
    expect(block.similarity).toBe(1);
    expect(block.fromFile).toBe("src/old.ts");
    expect(block.fromLine).toBe(11);
    expect(block.toFile).toBe("src/new.ts");
    expect(block.toLine).toBe(2);
    expect(block.lineCount).toBe(5);

    const srcAnn = result.annotations[movedAnnotationKey("src/old.ts", "old", 11)];
    expect(srcAnn).toMatchObject({
      moveGroupId: "move-1",
      classification: "exact",
      role: "source",
      peerFile: "src/new.ts",
      peerLine: 2,
    });
    const dstAnn = result.annotations[movedAnnotationKey("src/new.ts", "new", 2)];
    expect(dstAnn).toMatchObject({
      moveGroupId: "move-1",
      classification: "exact",
      role: "destination",
      peerFile: "src/old.ts",
      peerLine: 11,
    });
  });

  test("classifies moved block with minor modification as edited", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,6 +1,1 @@",
      "-export function formatUser(u: User) {",
      "-  const name = u.name.trim();",
      "-  const role = u.role.toLowerCase();",
      "-  const badge = `[${role}]`;",
      "-  return `${name} ${badge}`;",
      "-}",
      " export const ok = true;",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -20,1 +20,6 @@",
      " export const helper = 1;",
      "+export function formatUser(u: User) {",
      "+  const name = u.name.trim();",
      "+  const role = u.role.toUpperCase();",
      "+  const badge = `[${role}]`;",
      "+  return `${name} ${badge}`;",
      "+}",
    ].join("\n");

    const result = detectMovedCodeFromDiff(diff);
    expect(result.blocks.length).toBe(1);
    expect(result.blocks[0]!.classification).toBe("edited");
    expect(result.blocks[0]!.similarity).toBeGreaterThanOrEqual(0.65);
    expect(result.blocks[0]!.similarity).toBeLessThan(1);
  });

  test("ignores blocks under 3 non-trivial lines and in-place edits", () => {
    const smallAndInPlace = [
      "diff --git a/src/x.ts b/src/x.ts",
      "--- a/src/x.ts",
      "+++ b/src/x.ts",
      "@@ -1,4 +1,4 @@",
      "-const a = 1;",
      "-const b = 2;",
      "-const c = 3;",
      "+  const a = 1;",
      "+  const b = 2;",
      "+  const c = 3;",
      " export const done = true;",
      "diff --git a/src/y.ts b/src/y.ts",
      "--- a/src/y.ts",
      "+++ b/src/y.ts",
      "@@ -1,3 +1,1 @@",
      "-const tiny1 = 1;",
      "-const tiny2 = 2;",
      "-}",
      " export const y = 1;",
      "diff --git a/src/z.ts b/src/z.ts",
      "--- a/src/z.ts",
      "+++ b/src/z.ts",
      "@@ -1,1 +1,3 @@",
      " export const z = 1;",
      "+const tiny1 = 1;",
      "+const tiny2 = 2;",
      "+}",
    ].join("\n");

    const result = detectMovedCodeFromDiff(smallAndInPlace);
    expect(result.blocks).toEqual([]);
    expect(result.movedLinesCount).toBe(0);
  });
});

describe("PR layer manifests", () => {
  test("classifies files into logical layers with risk ratings and moved block counts", () => {
    expect(classifyFileLayer("src/core/types.ts")).toBe("schema-types");
    expect(classifyFileLayer("src/workstreams/pr-autofix.ts")).toBe("core-logic");
    expect(classifyFileLayer("src/daemon/rpc.ts")).toBe("api-rpc");
    expect(classifyFileLayer("desktop/renderer/components/Review.tsx")).toBe("ui");
    expect(classifyFileLayer("test/review/moved-and-layers.test.ts")).toBe("tests");
    expect(classifyFileLayer("docs/architecture.md")).toBe("docs-config");

    const files = [
      { path: "src/core/types.ts", status: "M", lines: [{ kind: "added" as const, text: "export type X = 1;", newLine: 1 }] },
      { path: "src/permissions/gate.ts", status: "M", lines: [{ kind: "added" as const, text: "case 'SetPrAutofix':", newLine: 96 }] },
      { path: "src/daemon/rpc.ts", status: "M", lines: [{ kind: "added" as const, text: "handle()", newLine: 10 }] },
      { path: "desktop/renderer/components/Review.tsx", status: "M", lines: [{ kind: "added" as const, text: "<div/>", newLine: 5 }] },
      { path: "test/workstreams/pr-autofix.test.ts", status: "A", lines: [{ kind: "added" as const, text: "test('x', () => {})", newLine: 1 }] },
      { path: "README.md", status: "M", lines: [{ kind: "added" as const, text: "# Docs", newLine: 1 }] },
    ];

    const movedCode = detectMovedCode([
      {
        path: "src/permissions/gate.ts",
        lines: [
          { kind: "hunk", text: "@@ -1,3 +1,0 @@" },
          { kind: "removed", text: "const alpha = checkOne();", oldLine: 1 },
          { kind: "removed", text: "const beta = checkTwo();", oldLine: 2 },
          { kind: "removed", text: "const gamma = checkThree();", oldLine: 3 },
        ],
      },
      {
        path: "src/daemon/rpc.ts",
        lines: [
          { kind: "hunk", text: "@@ -1,0 +1,3 @@" },
          { kind: "added", text: "const alpha = checkOne();", newLine: 1 },
          { kind: "added", text: "const beta = checkTwo();", newLine: 2 },
          { kind: "added", text: "const gamma = checkThree();", newLine: 3 },
        ],
      },
    ]);

    const manifest = buildPrLayerManifest(files, { title: "Tier 2.2 Parity", movedCode });
    expect(manifest.title).toBe("Tier 2.2 Parity");
    expect(manifest.layers.map((l) => l.id)).toEqual([
      "schema-types",
      "core-logic",
      "api-rpc",
      "ui",
      "tests",
      "docs-config",
    ]);

    const coreLayer = manifest.layers.find((l) => l.id === "core-logic")!;
    expect(coreLayer.risk).toBe("high"); // touches permissions/gate.ts
    expect(coreLayer.movedBlocksCount).toBe(1);

    const apiLayer = manifest.layers.find((l) => l.id === "api-rpc")!;
    expect(apiLayer.movedBlocksCount).toBe(1);

    const docsLayer = manifest.layers.find((l) => l.id === "docs-config")!;
    expect(docsLayer.risk).toBe("low");

    expect(manifest.summary).toContain("6 changed files");
    expect(manifest.summary).toContain("6 review layers");
    expect(manifest.summary).toContain("1 moved code block");
  });

  test("ReviewService enriches review_snapshot with movedCode and layers and serves review_layers", async () => {
    const repo = makeGitRepo();
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"), { recursive: true });
    writeFileSync(
      join(repo, "src/source.ts"),
      [
        "export function helperOne(x: number) {",
        "  const doubled = x * 2;",
        "  const tripled = x * 3;",
        "  const sum = doubled + tripled;",
        "  return sum;",
        "}",
        "export const stay = true;",
        "",
      ].join("\n"),
    );
    sh(repo, "add", ".");
    sh(repo, "commit", "-qm", "base");

    sh(repo, "checkout", "-qb", "feature/moved-layers");
    writeFileSync(join(repo, "src/source.ts"), "export const stay = true;\n");
    writeFileSync(
      join(repo, "src/target.ts"),
      [
        "export function helperOne(x: number) {",
        "  const doubled = x * 2;",
        "  const tripled = x * 3;",
        "  const sum = doubled + tripled;",
        "  return sum;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(join(repo, "test/target.test.ts"), "export const tested = true;\n");

    const svc = new ReviewService({ cwd: () => repo });
    const snapshot = (await svc.handle("review_snapshot", { cwd: repo })) as EnrichedReviewSnapshot;

    expect(snapshot.movedCode.blocks.length).toBe(1);
    expect(snapshot.movedCode.blocks[0]).toMatchObject({
      classification: "exact",
      fromFile: "src/source.ts",
      toFile: "src/target.ts",
    });
    expect(snapshot.layers.layers.map((l) => l.id)).toEqual(["core-logic", "tests"]);
    expect(snapshot.layers.layers[0]!.movedBlocksCount).toBe(1);

    const layersRpc = (await svc.handle("review_layers", { snapshotId: snapshot.id })) as {
      layers: EnrichedReviewSnapshot["layers"];
      movedCode: EnrichedReviewSnapshot["movedCode"];
    };
    expect(layersRpc.layers).toEqual(snapshot.layers);
    expect(layersRpc.movedCode.blocks.length).toBe(1);
  }, 15_000);
});
