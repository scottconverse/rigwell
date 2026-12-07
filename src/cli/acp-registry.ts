// CLI subcommand: `rigwell acp-registry list|install|remove <id>`
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildAcpCustomModelEntry,
  fetchAcpRegistry,
  installAcpAgent,
  listInstalledAcpAgents,
  removeAcpAgent,
  resolvePlatformDistribution,
} from "../storage/acp-registry.ts";
import { rigwellHome } from "../storage/paths.ts";

const USAGE = `Usage:
  rigwell acp-registry list [--registry <url|path>] [--installed] [--json]
  rigwell acp-registry install <id> [--registry <url|path>] [--sha256 <hex>] [--add-model] [--json]
  rigwell acp-registry remove <id> [--json]`;

function addInstalledAgentToSettings(installed: ReturnType<typeof buildAcpCustomModelEntry>): string {
  const settingsPath = path.join(rigwellHome(), "settings.json");
  let data: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      /* start fresh object if malformed */
    }
  }
  const existing = Array.isArray(data.customModels) ? (data.customModels as Record<string, unknown>[]) : [];
  const filtered = existing.filter(
    (m) => !(m && m.executionBackend === "acp" && m.model === installed.model),
  );
  filtered.push(installed);
  data.customModels = filtered;
  mkdirSync(path.dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  return settingsPath;
}

export async function acpRegistryMain(argv: string[]): Promise<number> {
  const [action, ...rest] = argv;
  if (!action || action === "--help" || action === "-h") {
    process.stdout.write(USAGE + "\n");
    return 0;
  }

  let registry: string | undefined;
  let sha256: string | undefined;
  let installedOnly = false;
  let addModel = false;
  let json = false;
  const positional: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--registry") {
      registry = rest[++i];
      if (!registry) {
        process.stderr.write("rigwell acp-registry: --registry requires a URL or file path\n");
        return 2;
      }
    } else if (arg === "--sha256") {
      sha256 = rest[++i];
      if (!sha256) {
        process.stderr.write("rigwell acp-registry: --sha256 requires a 64-char hex digest\n");
        return 2;
      }
    } else if (arg === "--installed") {
      installedOnly = true;
    } else if (arg === "--add-model") {
      addModel = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("-")) {
      process.stderr.write(`rigwell acp-registry: unknown option ${arg}\n`);
      return 2;
    } else {
      positional.push(arg);
    }
  }

  if (action === "list") {
    const installed = listInstalledAcpAgents();
    if (installedOnly) {
      if (json) {
        process.stdout.write(JSON.stringify({ installed }, null, 2) + "\n");
      } else if (installed.length === 0) {
        process.stdout.write("No ACP agents installed.\n");
      } else {
        for (const a of installed) {
          process.stdout.write(`${a.id}@${a.version}  (${a.platform})  ${a.command.join(" ")}\n`);
        }
      }
      return 0;
    }

    const { source, agents } = await fetchAcpRegistry({ registry });
    const installedById = new Map(installed.map((a) => [a.id, a]));
    if (json) {
      process.stdout.write(JSON.stringify({ source, agents, installed }, null, 2) + "\n");
    } else if (agents.length === 0) {
      process.stdout.write(`No ACP agents found in registry (${source}).\n`);
    } else {
      for (const a of agents) {
        const inst = installedById.get(a.id);
        const match = resolvePlatformDistribution(a);
        const tag = inst ? `[installed ${inst.version}]` : match ? `[${match.key}]` : "[unsupported platform]";
        process.stdout.write(`${a.id}@${a.version}  ${tag}  ${a.name}${a.description ? ` — ${a.description}` : ""}\n`);
      }
    }
    return 0;
  }

  if (action === "install") {
    const id = positional[0];
    if (!id) {
      process.stderr.write("rigwell acp-registry install: agent <id> is required\n");
      return 2;
    }
    const record = await installAcpAgent(id, { registry, sha256 });
    let settingsPath: string | undefined;
    if (addModel) {
      settingsPath = addInstalledAgentToSettings(buildAcpCustomModelEntry(record));
    }
    if (json) {
      process.stdout.write(JSON.stringify({ installed: record, ...(settingsPath ? { settingsPath } : {}) }, null, 2) + "\n");
    } else {
      process.stdout.write(`Installed ${record.id}@${record.version} (sha256 ${record.sha256.slice(0, 12)}…)\n`);
      process.stdout.write(`Command: ${JSON.stringify(record.command)}\n`);
      if (settingsPath) {
        process.stdout.write(`Added to customModels in ${settingsPath}\n`);
      }
    }
    return 0;
  }

  if (action === "remove") {
    const id = positional[0];
    if (!id) {
      process.stderr.write("rigwell acp-registry remove: agent <id> is required\n");
      return 2;
    }
    const removed = removeAcpAgent(id);
    if (json) {
      process.stdout.write(JSON.stringify({ id, removed }) + "\n");
    } else {
      process.stdout.write(removed ? `Removed ACP agent '${id}'.\n` : `ACP agent '${id}' was not installed.\n`);
    }
    return 0;
  }

  process.stderr.write(USAGE + "\n");
  return 2;
}
