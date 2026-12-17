// The shell boundary for a scoped Workstream member. Exact commands approved in the proposal run through
// RunCommand without a second prompt. Full shell, when the proposal approved it, stays behind the normal
// permission gate and cannot start in a folder outside the member worktree.
import { isAbsolute, relative, resolve } from "node:path";
import type { Tool } from "../core/types.ts";
import { classifyCommand } from "../permissions/command.ts";
import { createExecuteTool } from "../tools/execute.ts";
import type { MemberWriteScope } from "./write-scope.ts";

export type ShellDenial = { tool: string; command?: string; cwd?: string; paths?: string[] };

function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!rel) return true;
  if (isAbsolute(rel)) return false;
  const first = rel.split(/[\\/]/)[0]!;
  return process.platform === "win32" ? first.toLowerCase() !== ".." : first !== "..";
}

function chosenCwd(input: Record<string, unknown>, ctxCwd: string, root: string): string | undefined {
  const raw = input.cwd;
  if (raw !== undefined && (typeof raw !== "string" || !raw.trim())) return undefined;
  const cwd = raw ? resolve(ctxCwd, raw) : resolve(ctxCwd);
  return inside(root, cwd) ? cwd : undefined;
}

let runner: Tool | undefined;
const execute = () => (runner ??= createExecuteTool({ skipPermissions: true }));

export function guardMemberShell(tool: Tool, scope: MemberWriteScope, worktreeRoot: string | undefined, denied: (denial: ShellDenial) => void): Tool {
  if (tool.name !== "RunCommand" && tool.name !== "Execute") return tool;
  if (tool.name === "Execute" && scope.shell !== true) return {
    ...tool,
    async run(input) {
      denied({ tool: "Execute", command: typeof input.command === "string" ? input.command : undefined, cwd: typeof input.cwd === "string" ? input.cwd : undefined });
      return { isError: true, content: "Command denied: full shell was not approved for this Workstream member. Use RunCommand with an approved command, or ask the lead." };
    },
  };
  return {
    ...tool,
    async run(input, ctx) {
      const root = worktreeRoot ?? ctx.cwd;
      const cwd = chosenCwd(input, ctx.cwd, root);
      if (!cwd) {
        denied({ tool: tool.name, command: typeof input.command === "string" ? input.command : undefined, cwd: typeof input.cwd === "string" ? input.cwd : undefined });
        return { isError: true, content: "Command denied: cwd must stay inside this member's worktree." };
      }
      if (tool.name === "RunCommand") {
        const command = typeof input.command === "string" ? input.command : "";
        if (!scope.commands?.includes(command)) {
          denied({ tool: tool.name, command });
          return { isError: true, content: "Command denied: this exact command is not in the approved Workstream command list. Ask the lead to add it to the proposal." };
        }
        const kind = classifyCommand(command, { allow: [], deny: [], block: [] });
        if (kind.kind === "block" || kind.kind === "ask") {
          denied({ tool: tool.name, command });
          return { isError: true, content: kind.kind === "block" ? `Command denied: ${kind.match.reason}.` : `Command denied: this command needs interactive approval (${kind.match.reason}). Ask the lead to run it.` };
        }
        const { background: _background, riskLevel: _riskLevel, riskReason: _riskReason, ...safe } = input;
        return execute().run({ ...safe, command, cwd }, { ...ctx, cwd });
      }
      return tool.run({ ...input, cwd }, { ...ctx, cwd });
    },
  };
}
