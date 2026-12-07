// Builds a narrated PR Layer Manifest grouping changed files into logical review layers
// with deterministic heuristic summaries, risk ratings, and moved-code counts.
import type { DiffLine } from "./local.ts";
import { detectMovedCode, type MovedCodeResult } from "./moved-code.ts";
import { detectAddedDependencies, type AddedDependency } from "./dependency-gate.ts";

export type LayerRisk = "low" | "medium" | "high";

export interface PrLayer {
  id: string;
  title: string;
  rationale: string;
  risk: LayerRisk;
  files: string[];
  movedBlocksCount: number;
}

export interface PrLayerManifest {
  title: string;
  summary: string;
  layers: PrLayer[];
  addedDependencies?: AddedDependency[];
}

export interface LayerFileInput {
  path: string;
  oldPath?: string;
  status?: string;
  binary?: boolean;
  lines?: DiffLine[];
}

export interface BuildPrLayerManifestOptions {
  title?: string;
  movedCode?: MovedCodeResult;
}

type LayerId = "schema-types" | "core-logic" | "api-rpc" | "ui" | "tests" | "docs-config";

interface LayerSpec {
  id: LayerId;
  title: string;
  guidance: string;
}

const LAYER_ORDER: LayerSpec[] = [
  {
    id: "schema-types",
    title: "Schema & Types",
    guidance: "Review data contracts, schemas, and shared type definitions first.",
  },
  {
    id: "core-logic",
    title: "Core Logic",
    guidance: "Verify domain invariants, state transitions, and edge-case handling.",
  },
  {
    id: "api-rpc",
    title: "API & RPC",
    guidance: "Check protocol boundaries, input validation, and error mapping.",
  },
  {
    id: "ui",
    title: "UI & Components",
    guidance: "Inspect user-facing rendering, accessibility, and state updates.",
  },
  {
    id: "tests",
    title: "Tests",
    guidance: "Confirm behavioral coverage and regression assertions match the changes.",
  },
  {
    id: "docs-config",
    title: "Docs & Config",
    guidance: "Check documentation accuracy and build or runtime configuration changes.",
  },
];

const SENSITIVE_PATH_RE =
  /(^|\/)(auth|security|permissions?|gate|sandbox|policy|policies|crypto|migrations?|schema|protocol|secrets?|billing|payments?|daemon)(\/|\.|$)/i;

export function classifyFileLayer(filePath: string): LayerId {
  const p = filePath.replace(/\\/g, "/").toLowerCase();

  // Tests first so test files under any directory stay in Tests
  if (
    /(^|\/)(test|tests|__tests__|fixtures)(\/|$)/.test(p) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(p)
  ) {
    return "tests";
  }

  // Docs & Config
  if (
    /(^|\/)(docs|documentation|\.github|scripts)(\/|$)/.test(p) ||
    /\.(md|mdx|txt|rst|json|ya?ml|toml|ini|env|lock)$/.test(p) ||
    /(^|\/)(dockerfile|makefile|tsconfig.*|package\.json|bun\.lockb?|\.gitignore|\.eslintrc.*|\.prettierrc.*)$/.test(p)
  ) {
    return "docs-config";
  }

  // UI & Components
  if (
    /\.(tsx|jsx|css|scss|less|html|vue|svelte)$/.test(p) ||
    /(^|\/)(renderer|components|pages|views|ui|tui|styles)(\/|$)/.test(p)
  ) {
    return "ui";
  }

  // Schema & Types
  if (
    /\.(sql|prisma|graphql|gql|proto|avsc)$/.test(p) ||
    /\.d\.ts$/.test(p) ||
    /(^|\/)(schema|schemas|migrations?|types|interfaces|models)(\/|\.|$)/.test(p)
  ) {
    return "schema-types";
  }

  // API & RPC
  if (
    /(^|\/)(api|rpc|routes?|handlers?|controllers?|endpoints?|server|daemon|ipc|mcp|protocol)(\/|\.|$)/.test(p)
  ) {
    return "api-rpc";
  }

  return "core-logic";
}

function fileDiffStats(file: LayerFileInput): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of file.lines ?? []) {
    if (line.kind === "added") added++;
    else if (line.kind === "removed") removed++;
  }
  return { added, removed };
}

function assessLayerRisk(
  layerId: LayerId,
  files: LayerFileInput[],
  churn: number,
  movedBlocksCount: number,
): LayerRisk {
  if (layerId === "docs-config") {
    return files.some((f) => SENSITIVE_PATH_RE.test(f.path)) ? "medium" : "low";
  }
  if (layerId === "tests") {
    return churn > 500 ? "medium" : "low";
  }

  const touchesSensitive = files.some((f) => SENSITIVE_PATH_RE.test(f.path));
  const hasDeletes = files.some((f) => f.status === "D");
  if (touchesSensitive || churn > 300) {
    return "high";
  }
  if (
    layerId === "schema-types" ||
    layerId === "api-rpc" ||
    (layerId === "core-logic" && (churn > 40 || files.length >= 3 || hasDeletes)) ||
    (layerId === "ui" && (churn > 150 || files.length >= 4))
  ) {
    return "medium";
  }
  // Mostly moved code with minimal net churn is lower risk
  if (movedBlocksCount > 0 && churn <= 40) return "low";
  return "low";
}

const RISK_ORDER: Record<LayerRisk, number> = { low: 0, medium: 1, high: 2 };

export function buildPrLayerManifest(
  files: LayerFileInput[],
  opts: BuildPrLayerManifestOptions = {},
): PrLayerManifest {
  const movedCode =
    opts.movedCode ??
    detectMovedCode(
      files
        .filter((f) => !f.binary && Array.isArray(f.lines))
        .map((f) => ({ path: f.path, oldPath: f.oldPath, lines: f.lines! })),
    );

  const grouped = new Map<LayerId, LayerFileInput[]>();
  for (const file of files) {
    const layerId = classifyFileLayer(file.path);
    const list = grouped.get(layerId) ?? [];
    list.push(file);
    grouped.set(layerId, list);
  }

  const layers: PrLayer[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  let highestRisk: LayerRisk = "low";

  for (const spec of LAYER_ORDER) {
    const groupFiles = grouped.get(spec.id);
    if (!groupFiles || groupFiles.length === 0) continue;

    groupFiles.sort((a, b) => a.path.localeCompare(b.path));
    const filePaths = groupFiles.map((f) => f.path);
    const fileSet = new Set<string>(filePaths);
    for (const f of groupFiles) {
      if (f.oldPath) fileSet.add(f.oldPath);
    }

    let added = 0;
    let removed = 0;
    for (const f of groupFiles) {
      const s = fileDiffStats(f);
      added += s.added;
      removed += s.removed;
    }
    totalAdded += added;
    totalRemoved += removed;

    const movedGroupIds = new Set<string>();
    for (const block of movedCode.blocks) {
      if (fileSet.has(block.fromFile) || fileSet.has(block.toFile)) {
        movedGroupIds.add(block.moveGroupId);
      }
    }
    const movedBlocksCount = movedGroupIds.size;
    const risk = assessLayerRisk(spec.id, groupFiles, added + removed, movedBlocksCount);
    if (RISK_ORDER[risk] > RISK_ORDER[highestRisk]) highestRisk = risk;

    const fileWord = filePaths.length === 1 ? "file" : "files";
    const movedNote =
      movedBlocksCount > 0
        ? `, with ${movedBlocksCount} relocated code ${movedBlocksCount === 1 ? "block" : "blocks"}`
        : "";
    const diffNote = added > 0 || removed > 0 ? ` (+${added}/-${removed} lines)` : "";
    const rationale = `${filePaths.length} ${fileWord}${diffNote}${movedNote}. ${spec.guidance}`;

    layers.push({
      id: spec.id,
      title: spec.title,
      rationale,
      risk,
      files: filePaths,
      movedBlocksCount,
    });
  }

  const title = opts.title?.trim() || "PR Review Layers";
  if (files.length === 0) {
    return {
      title,
      summary: "No changed files in this review.",
      layers: [],
    };
  }

  const depGate = detectAddedDependencies(files);
  if (depGate.added.length > 0) {
    const names = depGate.added.map((d) => (d.spec ? `${d.name}@${d.spec}` : d.name)).join(", ");
    layers.unshift({
      id: "dependency-alert",
      title: "New Dependencies",
      rationale: `${depGate.added.length} newly added ${depGate.added.length === 1 ? "dependency" : "dependencies"} (${names}). Verify each package was explicitly requested before merging.`,
      risk: "high",
      files: depGate.files,
      movedBlocksCount: 0,
    });
    highestRisk = "high";
  }

  const totalMoved = movedCode.blocks.length;
  const movedSummary =
    totalMoved > 0
      ? ` Detected ${totalMoved} moved code ${totalMoved === 1 ? "block" : "blocks"} (${movedCode.movedLinesCount} lines).`
      : "";
  const depSummary =
    depGate.added.length > 0
      ? ` Flagged ${depGate.added.length} newly added ${depGate.added.length === 1 ? "dependency" : "dependencies"}.`
      : "";
  const summary = `${files.length} changed ${files.length === 1 ? "file" : "files"} (+${totalAdded}/-${totalRemoved} lines) organized into ${layers.length} review ${layers.length === 1 ? "layer" : "layers"}; highest risk: ${highestRisk}.${movedSummary}${depSummary}`;

  return { title, summary, layers, ...(depGate.added.length > 0 ? { addedDependencies: depGate.added } : {}) };
}
