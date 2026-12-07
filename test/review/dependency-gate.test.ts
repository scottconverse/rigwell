import { describe, expect, test } from "bun:test";
import { detectAddedDependencies } from "../../src/review/dependency-gate.ts";
import { buildPrLayerManifest } from "../../src/review/layers.ts";

describe("Unrequested-Dependency Gate", () => {
  test("flags newly added npm, Cargo, Python, and Go dependencies while ignoring version bumps and removals", () => {
    const res = detectAddedDependencies([
      {
        path: "package.json",
        lines: [
          { kind: "context", text: '  "dependencies": {' },
          { kind: "removed", text: '    "lodash": "^4.17.20",' },
          { kind: "added", text: '    "lodash": "^4.17.21",' }, // bump -> NOT new
          { kind: "added", text: '    "left-pad": "^1.3.0",' }, // NEW
          { kind: "removed", text: '    "old-pkg": "^1.0.0"' }, // removed -> NOT new
        ],
      },
      {
        path: "Cargo.toml",
        lines: [
          { kind: "added", text: 'serde = "1.0.210"' },
          { kind: "added", text: 'version = "0.7.0"' }, // metadata -> ignored
        ],
      },
      {
        path: "requirements.txt",
        lines: [
          { kind: "added", text: "requests>=2.32.0" },
          { kind: "added", text: "# comment" },
        ],
      },
      {
        path: "go.mod",
        lines: [{ kind: "added", text: "\tgithub.com/pkg/errors v0.9.1" }],
      },
    ]);

    expect(res.added).toEqual([
      { name: "serde", spec: "1.0.210", ecosystem: "cargo", file: "Cargo.toml" },
      { name: "github.com/pkg/errors", spec: "v0.9.1", ecosystem: "go", file: "go.mod" },
      { name: "left-pad", spec: "^1.3.0", ecosystem: "npm", file: "package.json" },
      { name: "requests", spec: ">=2.32.0", ecosystem: "python", file: "requirements.txt" },
    ]);
    expect(res.files).toEqual(["Cargo.toml", "go.mod", "package.json", "requirements.txt"]);
  });

  test("prepends high-risk dependency-alert layer in buildPrLayerManifest when new dependencies appear", () => {
    const manifest = buildPrLayerManifest([
      {
        path: "package.json",
        lines: [{ kind: "added", text: '    "unrequested-lib": "^2.0.0"' }],
      },
      {
        path: "src/app.ts",
        lines: [{ kind: "added", text: "export const ok = true;" }],
      },
    ]);

    expect(manifest.layers[0]?.id).toBe("dependency-alert");
    expect(manifest.layers[0]?.risk).toBe("high");
    expect(manifest.layers[0]?.rationale).toContain("unrequested-lib@^2.0.0");
    expect(manifest.addedDependencies).toHaveLength(1);
    expect(manifest.summary).toContain("Flagged 1 newly added dependency");
  });

  test("does not add dependency-alert layer when only version bumps occur", () => {
    const manifest = buildPrLayerManifest([
      {
        path: "package.json",
        lines: [
          { kind: "removed", text: '    "zod": "^3.23.0"' },
          { kind: "added", text: '    "zod": "^3.24.0"' },
        ],
      },
    ]);
    expect(manifest.layers.some((l) => l.id === "dependency-alert")).toBe(false);
    expect(manifest.addedDependencies).toBeUndefined();
  });
});
