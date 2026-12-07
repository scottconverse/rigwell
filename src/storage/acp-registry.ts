// Clean-room ACP Registry installer with mandatory SHA-256 verification.
// Installs verified ACP agent binaries into ~/.rigwell/tools/<agent-id>/<version>/
// and tracks installed agents in ~/.rigwell/tools/installed.json.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { rigwellHome } from "./paths.ts";
import type { CustomModelEntry } from "./settings.ts";

export const DEFAULT_ACP_REGISTRY_URL = "https://agentclientprotocol.com/registry.json";

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/i;

export interface AcpArtifactDistribution {
  url: string;
  sha256: string;
  /** Optional relative binary path inside an archive, or binary filename for direct downloads. */
  binary?: string;
  /** Command arguments appended after the installed binary path (e.g. ["acp"]). */
  args?: string[];
  /** Explicit archive format override ("zip" | "tar.gz" | "raw"). Auto-detected from URL if omitted. */
  archive?: "zip" | "tar.gz" | "raw";
}

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  description?: string;
  homepage?: string;
  repository?: string;
  /** Platform-keyed binary distributions (e.g. "win32-x64", "darwin-arm64", "linux-x64"). */
  distribution: Record<string, AcpArtifactDistribution>;
  /** Default command args if a platform entry omits args. */
  args?: string[];
}

export interface InstalledAcpAgent {
  id: string;
  name: string;
  version: string;
  platform: string;
  binaryPath: string;
  command: string[];
  sha256: string;
  registryUrl: string;
  installedAt: string;
}

export interface AcpRegistryOptions {
  /** Override registry URL or local file path (defaults to RIGWELL_ACP_REGISTRY_URL or official URL). */
  registry?: string;
  /** Override tools root directory (defaults to ~/.rigwell/tools). */
  toolsDir?: string;
  /** Override platform key for testing (defaults to `${process.platform}-${process.arch}`). */
  platformKey?: string;
  /** Injectable fetch function for deterministic tests. */
  fetchFn?: typeof fetch;
}

/** Validate an agent id or version segment to prevent path traversal. */
export function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SAFE_SEGMENT.test(trimmed) || trimmed === "." || trimmed === ".." || trimmed.includes("..")) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

/** Compute lowercase hex SHA-256 digest of a byte buffer. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").toLowerCase();
}

/** Default tools directory: ~/.rigwell/tools. */
export function acpToolsDir(override?: string): string {
  return override ? path.resolve(override) : path.join(rigwellHome(), "tools");
}

/** Candidate platform keys in priority order for matching registry distributions. */
export function platformAliases(platformKey = `${process.platform}-${process.arch}`): string[] {
  const lower = platformKey.toLowerCase();
  const aliases = [lower];
  if (lower.startsWith("win32-")) aliases.push(lower.replace("win32-", "windows-"));
  if (lower.startsWith("windows-")) aliases.push(lower.replace("windows-", "win32-"));
  if (lower.endsWith("-x64")) {
    aliases.push(lower.replace("-x64", "-amd64"));
    if (lower.startsWith("win32-")) aliases.push("windows-amd64");
  }
  if (lower.endsWith("-arm64")) {
    aliases.push(lower.replace("-arm64", "-aarch64"));
  }
  return [...new Set(aliases)];
}

/** Resolve the matching platform distribution from an ACP registry agent entry. */
export function resolvePlatformDistribution(
  agent: AcpRegistryAgent,
  platformKey = `${process.platform}-${process.arch}`,
): { key: string; dist: AcpArtifactDistribution } | undefined {
  const map = agent.distribution ?? {};
  for (const alias of platformAliases(platformKey)) {
    const dist = map[alias];
    if (dist && typeof dist.url === "string" && dist.url.trim()) {
      return { key: alias, dist };
    }
  }
  return undefined;
}

/** Parse an ACP registry JSON document (single agent, `{ agents: [...] }`, or `[...]`). */
export function parseAcpRegistryDocument(raw: unknown): AcpRegistryAgent[] {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).agents)
      ? ((raw as Record<string, unknown>).agents as unknown[])
      : raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).id === "string"
        ? [raw]
        : [];

  const agents: AcpRegistryAgent[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || !SAFE_SEGMENT.test(r.id)) continue;
    if (typeof r.version !== "string" || !SAFE_SEGMENT.test(r.version)) continue;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : r.id;
    const rawDist = r.distribution;
    const distribution: Record<string, AcpArtifactDistribution> = {};

    // Support both { distribution: { "linux-x64": { url, sha256, ... } } }
    // and { distribution: { binary: { "linux-x64": { archive, cmd, args, sha256 } } } }
    const distSource =
      rawDist && typeof rawDist === "object" && !Array.isArray(rawDist)
        ? (rawDist as Record<string, unknown>).binary &&
          typeof (rawDist as Record<string, unknown>).binary === "object" &&
          !Array.isArray((rawDist as Record<string, unknown>).binary)
          ? ((rawDist as Record<string, unknown>).binary as Record<string, unknown>)
          : (rawDist as Record<string, unknown>)
        : {};

    for (const [plat, entry] of Object.entries(distSource)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const url = typeof e.url === "string" ? e.url : typeof e.archive === "string" && /^https?:\/\//i.test(e.archive) ? e.archive : undefined;
      const sha256 = typeof e.sha256 === "string" ? e.sha256.trim().toLowerCase() : "";
      if (!url) continue;
      const args = Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === "string") : undefined;
      const binary = typeof e.binary === "string" ? e.binary : typeof e.cmd === "string" ? e.cmd : undefined;
      const archive =
        e.archive === "zip" || e.archive === "tar.gz" || e.archive === "raw"
          ? e.archive
          : undefined;
      distribution[plat.toLowerCase()] = { url, sha256, ...(binary ? { binary } : {}), ...(args ? { args } : {}), ...(archive ? { archive } : {}) };
    }

    const defaultArgs = Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === "string") : undefined;
    agents.push({
      id: r.id,
      name,
      version: r.version,
      ...(typeof r.description === "string" ? { description: r.description } : {}),
      ...(typeof r.homepage === "string" ? { homepage: r.homepage } : {}),
      ...(typeof r.repository === "string" ? { repository: r.repository } : {}),
      ...(defaultArgs ? { args: defaultArgs } : {}),
      distribution,
    });
  }
  return agents;
}

/** Load registry JSON from an HTTP(S) URL or a local file path. */
export async function fetchAcpRegistry(opts: AcpRegistryOptions = {}): Promise<{ source: string; agents: AcpRegistryAgent[] }> {
  const source = opts.registry ?? process.env.RIGWELL_ACP_REGISTRY_URL ?? DEFAULT_ACP_REGISTRY_URL;
  let parsed: unknown;
  if (/^https?:\/\//i.test(source)) {
    const fetchImpl = opts.fetchFn ?? fetch;
    const res = await fetchImpl(source, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      throw new Error(`Failed to fetch ACP registry (${res.status} ${res.statusText}): ${source}`);
    }
    parsed = await res.json();
  } else {
    const resolved = path.resolve(source);
    if (!existsSync(resolved)) {
      throw new Error(`ACP registry file not found: ${resolved}`);
    }
    parsed = JSON.parse(readFileSync(resolved, "utf8"));
  }
  return { source, agents: parseAcpRegistryDocument(parsed) };
}

function installedManifestPath(toolsDir?: string): string {
  return path.join(acpToolsDir(toolsDir), "installed.json");
}

/** Read all locally installed ACP agents from ~/.rigwell/tools/installed.json. */
export function listInstalledAcpAgents(toolsDir?: string): InstalledAcpAgent[] {
  const file = installedManifestPath(toolsDir);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as InstalledAcpAgent[]) : [];
  } catch {
    return [];
  }
}

function saveInstalledAcpAgents(agents: InstalledAcpAgent[], toolsDir?: string): void {
  const root = acpToolsDir(toolsDir);
  mkdirSync(root, { recursive: true });
  const file = installedManifestPath(toolsDir);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(agents, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

function detectArchiveKind(url: string, explicit?: "zip" | "tar.gz" | "raw"): "zip" | "tar.gz" | "raw" {
  if (explicit) return explicit;
  const cleanUrl = url.split("?")[0]!.toLowerCase();
  if (cleanUrl.endsWith(".tar.gz") || cleanUrl.endsWith(".tgz")) return "tar.gz";
  if (cleanUrl.endsWith(".zip")) return "zip";
  return "raw";
}

function assertInsideDir(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(rootDir, candidatePath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Refusing path outside install directory: ${candidatePath}`);
  }
  return resolvedTarget;
}

/**
 * Install an ACP agent from a registry with mandatory SHA-256 verification.
 * Rejects any artifact that lacks a valid 64-char SHA-256 digest or fails digest verification.
 */
export async function installAcpAgent(
  agentId: string,
  opts: AcpRegistryOptions & { sha256?: string } = {},
): Promise<InstalledAcpAgent> {
  const safeId = assertSafeSegment(agentId, "agent id");
  const { source, agents } = await fetchAcpRegistry(opts);
  const agent = agents.find((a) => a.id === safeId);
  if (!agent) {
    throw new Error(`ACP agent '${safeId}' not found in registry (${source})`);
  }

  const safeVersion = assertSafeSegment(agent.version, "agent version");
  const platformKey = opts.platformKey ?? `${process.platform}-${process.arch}`;
  const resolved = resolvePlatformDistribution(agent, platformKey);
  if (!resolved) {
    throw new Error(`ACP agent '${safeId}@${safeVersion}' has no artifact for platform '${platformKey}'`);
  }

  const expectedSha = (opts.sha256 ?? resolved.dist.sha256 ?? "").trim().toLowerCase();
  if (!SHA256_HEX.test(expectedSha)) {
    throw new Error(
      `Refusing to install '${safeId}@${safeVersion}': missing or invalid SHA-256 digest in registry manifest`,
    );
  }

  // Download bytes (supports http(s):// or local file path for offline/test registries)
  let bytes: Uint8Array;
  if (/^https?:\/\//i.test(resolved.dist.url)) {
    const fetchImpl = opts.fetchFn ?? fetch;
    const res = await fetchImpl(resolved.dist.url);
    if (!res.ok) {
      throw new Error(`Failed to download '${safeId}' artifact (${res.status} ${res.statusText}): ${resolved.dist.url}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    const localFile = path.resolve(resolved.dist.url);
    if (!existsSync(localFile)) {
      throw new Error(`Artifact file not found: ${localFile}`);
    }
    bytes = new Uint8Array(readFileSync(localFile));
  }

  // Mandatory SHA-256 verification before touching the install directory
  const actualSha = sha256Hex(bytes);
  if (actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 verification failed for '${safeId}@${safeVersion}': expected ${expectedSha}, got ${actualSha}`,
    );
  }

  const root = acpToolsDir(opts.toolsDir);
  const installDir = path.join(root, safeId, safeVersion);
  const stagingDir = path.join(root, `.staging-${safeId}-${safeVersion}-${process.pid}-${Date.now()}`);
  mkdirSync(stagingDir, { recursive: true });

  try {
    const archiveKind = detectArchiveKind(resolved.dist.url, resolved.dist.archive);
    let binaryPath: string;

    if (archiveKind === "raw") {
      const defaultBinName = process.platform === "win32" ? `${safeId}.exe` : safeId;
      const binName = resolved.dist.binary ? path.basename(resolved.dist.binary) : defaultBinName;
      binaryPath = assertInsideDir(stagingDir, binName);
      writeFileSync(binaryPath, bytes);
      if (process.platform !== "win32") {
        chmodSync(binaryPath, 0o755);
      }
      binaryPath = path.join(installDir, path.relative(stagingDir, binaryPath));
    } else if (archiveKind === "tar.gz") {
      const archivePath = path.join(stagingDir, "artifact.tar.gz");
      writeFileSync(archivePath, bytes);
      const extractDir = path.join(stagingDir, "out");
      mkdirSync(extractDir, { recursive: true });
      const res = spawnSync("tar", ["-xzf", archivePath, "-C", extractDir], { encoding: "utf8", windowsHide: true });
      if (res.status !== 0) {
        throw new Error(`Failed to extract tar.gz for '${safeId}': ${(res.stderr || res.stdout || "").trim()}`);
      }
      rmSync(archivePath, { force: true });
      const relBin = resolved.dist.binary ?? (process.platform === "win32" ? `${safeId}.exe` : safeId);
      const candidate = assertInsideDir(extractDir, relBin);
      if (!existsSync(candidate)) {
        throw new Error(`Expected binary '${relBin}' not found in extracted archive for '${safeId}'`);
      }
      if (process.platform !== "win32") chmodSync(candidate, 0o755);
      binaryPath = path.join(installDir, "out", path.relative(extractDir, candidate));
    } else {
      const archivePath = path.join(stagingDir, "artifact.zip");
      writeFileSync(archivePath, bytes);
      const extractDir = path.join(stagingDir, "out");
      mkdirSync(extractDir, { recursive: true });
      const res =
        process.platform === "win32"
          ? spawnSync(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`],
              { encoding: "utf8", windowsHide: true },
            )
          : spawnSync("unzip", ["-o", archivePath, "-d", extractDir], { encoding: "utf8", windowsHide: true });
      if (res.status !== 0) {
        throw new Error(`Failed to extract zip for '${safeId}': ${(res.stderr || res.stdout || "").trim()}`);
      }
      rmSync(archivePath, { force: true });
      const relBin = resolved.dist.binary ?? (process.platform === "win32" ? `${safeId}.exe` : safeId);
      const candidate = assertInsideDir(extractDir, relBin);
      if (!existsSync(candidate)) {
        throw new Error(`Expected binary '${relBin}' not found in extracted archive for '${safeId}'`);
      }
      if (process.platform !== "win32") chmodSync(candidate, 0o755);
      binaryPath = path.join(installDir, "out", path.relative(extractDir, candidate));
    }

    // Atomically move verified staging directory into ~/.rigwell/tools/<id>/<version>
    mkdirSync(path.dirname(installDir), { recursive: true });
    if (existsSync(installDir)) rmSync(installDir, { recursive: true, force: true });
    renameSync(stagingDir, installDir);

    const args = resolved.dist.args ?? agent.args ?? [];
    const record: InstalledAcpAgent = {
      id: safeId,
      name: agent.name,
      version: safeVersion,
      platform: resolved.key,
      binaryPath,
      command: [binaryPath, ...args],
      sha256: actualSha,
      registryUrl: source,
      installedAt: new Date().toISOString(),
    };

    const existing = listInstalledAcpAgents(opts.toolsDir).filter((x) => x.id !== safeId);
    existing.push(record);
    saveInstalledAcpAgents(existing, opts.toolsDir);
    return record;
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

/** Remove an installed ACP agent from ~/.rigwell/tools/<id>/ and installed.json. */
export function removeAcpAgent(agentId: string, toolsDir?: string): boolean {
  const safeId = assertSafeSegment(agentId, "agent id");
  const existing = listInstalledAcpAgents(toolsDir);
  const next = existing.filter((x) => x.id !== safeId);
  const agentRoot = path.join(acpToolsDir(toolsDir), safeId);
  const existed = existing.length !== next.length || existsSync(agentRoot);
  if (existsSync(agentRoot)) {
    rmSync(agentRoot, { recursive: true, force: true });
  }
  if (existing.length !== next.length) {
    saveInstalledAcpAgents(next, toolsDir);
  }
  return existed;
}

/** Build a ready-to-save `customModels[]` entry for an installed ACP agent. */
export function buildAcpCustomModelEntry(installed: InstalledAcpAgent): CustomModelEntry {
  return {
    model: installed.id,
    displayName: `${installed.name} (ACP)`,
    provider: "generic-chat-completion-api",
    executionBackend: "acp",
    command: [...installed.command],
  };
}
