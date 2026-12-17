import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Tool } from "../core/types.ts";
import { classifyCommand } from "../permissions/command.ts";
import { parsePatch } from "../tools/apply-patch.ts";
import { resolvePath } from "../tools/util.ts";

export interface MemberWriteScope { name: string; writeFiles: string[]; commands?: string[]; shell?: boolean }

export function approvedWriteScopes(agents: unknown): MemberWriteScope[] | undefined {
  if (!Array.isArray(agents) || !agents.some((agent) => agent && typeof agent === "object" && ("writeFiles" in agent || "commands" in agent || "shell" in agent))) return undefined;
  const scopes: MemberWriteScope[] = [];
  const names = new Set<string>();
  for (const agent of agents) {
    const name = typeof agent?.name === "string" ? agent.name.trim() : "";
    if (!name || names.has(name.toLowerCase()) || !Array.isArray(agent.writeFiles)) {
      throw new Error("A scoped proposal requires a unique name and an explicit writeFiles array for every member");
    }
    const writeFiles = agent.writeFiles.map((file: unknown) => {
      if (typeof file !== "string" || !file || file !== file.trim()) throw new Error("Write files must be exact worktree-relative file paths");
      const parts = file.split(/[/\\]/);
      if (parts.some((part) => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) || /^(\.git|\.rigwell|con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) {
        throw new Error(`Unsafe or non-relative Workstream write file: ${file}`);
      }
      return parts.join("/");
    });
    let commands: string[] | undefined;
    if (agent.commands !== undefined) {
      if (!Array.isArray(agent.commands) || agent.commands.length > 30) throw new Error(`${name} commands must be an array of at most 30 exact command strings`);
      commands = agent.commands.map((command: unknown) => {
        if (typeof command !== "string" || !command.trim() || command !== command.trim() || /[\r\n\x00]/.test(command) || command.length > 2000) throw new Error(`${name} commands must be exact non-empty command strings`);
        const kind = classifyCommand(command, { allow: [], deny: [], block: [] });
        if (kind.kind === "block") throw new Error(`Command for ${name} is blocked: ${kind.match.reason}`);
        if (kind.kind === "ask") throw new Error(`Command for ${name} needs interactive approval and cannot be pre-approved: ${command}`);
        return command;
      });
      commands = [...new Set(commands)];
    }
    if (agent.shell !== undefined && typeof agent.shell !== "boolean") throw new Error(`${name} shell must be a boolean`);
    names.add(name.toLowerCase());
    scopes.push({ name, writeFiles: [...new Set<string>(writeFiles)], ...(commands?.length ? { commands } : {}), ...(agent.shell === true ? { shell: true } : {}) });
  }
  return scopes;
}

// Only these direct tools can run automatically for a scoped member. Scripts, extensions and native tools
// are separate execution paths and cannot inherit a file allowlist merely by displaying it to the model.
export const scopedMemberTools = ["Read", "LS", "Grep", "Glob", "Create", "Edit", "ApplyPatch", "RunCommand", "AskUser", "TodoWrite", "ListAgents", "SendMessage", "CreateListener"];

function hasUnlinkedRoot(cwd: string): boolean {
  const root = resolve(cwd);
  const actual = realpathSync(root);
  if (process.platform === "win32") return actual.toLowerCase() === root.toLowerCase();
  if (actual === root) return true;

  // macOS temporary directories can be reached through these fixed system aliases.
  const alias = ["/var", "/tmp"].find((path) => root.startsWith(`${path}/`));
  if (process.platform !== "darwin" || !alias || actual !== `/private${root}`) return false;
  for (let current = root; current !== alias; current = dirname(current)) {
    if (!lstatSync(current).isDirectory()) return false;
  }
  return resolve("/", readlinkSync(alias)) === `/private${alias}`;
}

function fileInScope(raw: string, cwd: string, files: string[]): boolean {
  const target = resolvePath(raw, cwd);
  const rel = relative(cwd, target);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return false;
  const parts = rel.split(sep);
  const canonical = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  if (!files.some((file) => canonical(file) === canonical(parts.join("/")))) return false;
  // Check the root and each existing component. A symlink, junction or hard link can write outside the assignment.
  if (!hasUnlinkedRoot(cwd)) return false;
  let current = cwd;
  for (const [index, component] of parts.entries()) {
    current = resolve(current, component);
    try {
      const stat = lstatSync(current);
      if (index === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
  return true;
}

export function guardMemberWrites(tool: Tool, files: string[], denied: (paths: string[]) => void): Tool {
  if (!["Create", "Edit", "ApplyPatch"].includes(tool.name)) return tool;
  return { ...tool, async run(input, ctx) {
    let paths: string[];
    try {
      paths = tool.name === "ApplyPatch" ? parsePatch(String(input.input ?? "")).map((op) => op.path) : [String(input.path ?? "")];
      if (paths.every((path) => fileInScope(path, ctx.cwd, files))) return tool.run(input, ctx);
    } catch (error) {
      return { isError: true, content: `Cannot verify Workstream write scope: ${(error as Error).message}` };
    }
    denied(paths);
    return { isError: true, content: "Write denied by the approved Workstream file assignment. Ask the lead to handle the operation." };
  } };
}
