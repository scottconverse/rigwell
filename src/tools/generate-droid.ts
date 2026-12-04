// GenerateDroid: creates a custom subagent markdown definition matching src/subagents/agents.ts format.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "../config/levels.ts";
import type { Tool } from "../core/types.ts";
import { rigwellHome } from "../storage/paths.ts";
import { boolArg, fail, strArg } from "./util.ts";

export const DROID_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function yamlString(value: string): string {
  // Use JSON string quoting when the value contains characters that could be special in YAML.
  if (
    value === "" ||
    /[:#\[\]{}&*!|>'"%@`?,\r\n]/.test(value) ||
    /^\s|\s$/.test(value) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function stringListArg(input: Record<string, unknown>, key: string): string[] | undefined | null {
  const val = input[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string" && x.trim().length > 0)) return null;
  return val.map((x) => x.trim());
}

export function resolveDroidFilePath(name: string, scope: "project" | "user", cwd: string): string {
  if (scope === "user") {
    return path.join(rigwellHome(), "agents", `${name}.md`);
  }
  const root = projectRoot(cwd) ?? path.resolve(cwd);
  return path.join(root, ".rigwell", "agents", `${name}.md`);
}

export function formatDroidFile(opts: {
  name: string;
  description: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string;
  tools?: string[];
  mcpServers?: string[];
}): string {
  const lines: string[] = ["---", `name: ${yamlString(opts.name)}`, `description: ${yamlString(opts.description)}`];
  if (opts.model) lines.push(`model: ${yamlString(opts.model)}`);
  if (opts.reasoningEffort) lines.push(`reasoningEffort: ${yamlString(opts.reasoningEffort)}`);
  if (opts.tools?.length) {
    lines.push("tools:");
    for (const t of opts.tools) lines.push(`  - ${yamlString(t)}`);
  }
  if (opts.mcpServers?.length) {
    lines.push("mcpServers:");
    for (const m of opts.mcpServers) lines.push(`  - ${yamlString(m)}`);
  }
  lines.push("---", "", opts.prompt.trim(), "");
  return lines.join("\n");
}

export const GENERATE_DROID_DESC =
  "Creates a custom subagent definition (.md with YAML frontmatter and system prompt).\n" +
  "- name: kebab-case identifier (^[a-z0-9][a-z0-9-]{0,63}$).\n" +
  "- description: short summary shown in the Task subagent catalog.\n" +
  "- prompt: markdown system prompt for the subagent.\n" +
  "- scope: 'project' (<project>/.rigwell/agents/<name>.md, default) or 'user' (<rigwellHome>/agents/<name>.md).\n" +
  "- Optional: model, reasoningEffort, tools, mcpServers, overwrite (default false).";

export function createGenerateDroidTool(): Tool {
  return {
    name: "GenerateDroid",
    description: GENERATE_DROID_DESC,
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,63}$",
          description: "Kebab-case identifier for the custom subagent.",
        },
        description: { type: "string", description: "Short description of what the subagent does." },
        prompt: { type: "string", description: "System prompt (markdown body) for the subagent." },
        scope: {
          type: "string",
          enum: ["project", "user"],
          description: "Where to save the subagent: 'project' (default) or 'user'.",
        },
        model: { type: "string", description: "Optional model id or 'inherit'." },
        reasoningEffort: { type: "string", description: "Optional reasoning effort level." },
        tools: {
          type: "array",
          items: { type: "string" },
          description: "Optional allow-list of tool names for the subagent.",
        },
        mcpServers: {
          type: "array",
          items: { type: "string" },
          description: "Optional allow-list of MCP server names for the subagent.",
        },
        overwrite: {
          type: "boolean",
          description: "Overwrite an existing agent file with the same name. Default false.",
        },
      },
      required: ["name", "description", "prompt"],
      additionalProperties: false,
    },
    category: "edit",
    async run(input, ctx) {
      const name = strArg(input, "name")?.trim() ?? "";
      if (!DROID_NAME_RE.test(name)) {
        return fail("Invalid name: must match ^[a-z0-9][a-z0-9-]{0,63}$ (lowercase kebab-case).");
      }
      const description = strArg(input, "description")?.trim() ?? "";
      if (!description) return fail("description is required.");
      const prompt = strArg(input, "prompt")?.trim() ?? "";
      if (!prompt) return fail("prompt is required.");

      const rawScope = input.scope ?? "project";
      if (rawScope !== "project" && rawScope !== "user") {
        return fail('scope must be "project" or "user".');
      }
      const scope: "project" | "user" = rawScope;

      const model = strArg(input, "model")?.trim() || undefined;
      const reasoningEffort = strArg(input, "reasoningEffort")?.trim() || undefined;
      const tools = stringListArg(input, "tools");
      if (tools === null) return fail("tools must be an array of non-empty strings.");
      const mcpServers = stringListArg(input, "mcpServers");
      if (mcpServers === null) return fail("mcpServers must be an array of non-empty strings.");
      const overwrite = boolArg(input, "overwrite");

      const filePath = resolveDroidFilePath(name, scope, ctx.cwd);
      if (existsSync(filePath) && !overwrite) {
        return fail(`Custom agent "${name}" already exists at ${filePath}. Pass overwrite: true to replace it.`);
      }

      const content = formatDroidFile({ name, description, prompt, model, reasoningEffort, tools, mcpServers });
      try {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, content, "utf8");
      } catch (e) {
        return fail(`Failed to write custom agent file ${filePath}: ${(e as Error)?.message ?? String(e)}`);
      }

      return {
        content: `Created custom agent "${name}" (${scope}) at ${filePath}`,
        data: { name, scope, filePath, overwritten: overwrite },
      };
    },
  };
}
