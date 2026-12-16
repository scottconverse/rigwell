// The bundled DeskDive core: a pinned build of lymvista/DeskDive that a Rigwell release carries in
// resources/deskdive. Desktop capture and input need an OS-level process, which Rigwell does not have in
// src/tools, so the catalog entry points here instead of asking the user for a path.
// Nothing in this module downloads or starts anything: scripts/fetch-deskdive.ts stages the binary at build
// time, and the MCP client starts it like any other stdio server.
import { existsSync } from "node:fs";
import path from "node:path";

/** Template token a bundled catalog entry uses for the DeskDive executable. */
export const DESKDIVE_TOKEN = "rigwell.deskdive";

const binaryName = (platform: NodeJS.Platform): string => (platform === "win32" ? "deskdive.exe" : "deskdive");

export interface DeskDiveLookup {
  env?: NodeJS.ProcessEnv;
  /** The daemon entry script (process.argv[1]); a packaged daemon sits in resources/daemon/src/cli. */
  script?: string;
  platform?: NodeJS.Platform;
  /** Repository root, used to find the staged development build. */
  root?: string;
}

/**
 * Absolute path of the DeskDive executable this build ships.
 * Throws a message the Connectors dialog can show when the build has no binary, rather than starting nothing.
 */
export function deskdiveBinary(opts: DeskDiveLookup = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const override = env.RIGWELL_DESKDIVE;
  if (override) {
    if (!path.isAbsolute(override)) throw new Error("RIGWELL_DESKDIVE must be an absolute path");
    if (!existsSync(override)) throw new Error(`RIGWELL_DESKDIVE points at a missing file: ${override}`);
    return override;
  }
  const script = opts.script ?? process.argv[1];
  const root = opts.root ?? path.resolve(import.meta.dir, "../..");
  const candidates = [
    ...(script ? [path.resolve(path.dirname(script), "../../../deskdive", binaryName(platform))] : []),
    path.join(root, "desktop", "build", "stage", "deskdive", binaryName(platform)),
  ];
  const found = candidates.find((file) => existsSync(file));
  if (!found) {
    throw new Error("This Rigwell build does not include DeskDive; run bun run deskdive:fetch to stage it, or install a release that bundles it");
  }
  return found;
}
