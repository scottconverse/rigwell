// Every release surface must agree before packaging reads a version or the site publishes one.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

test("release manifests and notes name one version", () => {
  const pkg = read("package.json"), desktop = read("desktop/package.json");
  const lock = read("desktop/package-lock.json"), registry = read("docs/acp-registry.json");
  const version = pkg.version;
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(desktop.version).toBe(version);
  expect(lock.version).toBe(version);
  expect(lock.packages[""].version).toBe(version);
  expect(registry.version).toBe(version);
  for (const entry of Object.values(registry.distribution) as { url: string; checksumsUrl: string }[]) {
    expect(entry.url).toContain(`/v${version}/`);
    expect(entry.url.split("/").pop()).toContain(version);
    expect(entry.checksumsUrl).toContain(`/v${version}/`);
  }
  expect(existsSync(join(root, "docs", `release-${version}.md`))).toBe(true);
  expect(readFileSync(join(root, "README.md"), "utf8")).toContain(`release-${version}.md`);
});
