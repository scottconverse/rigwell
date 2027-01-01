// An MCP tool as a deferred Tool (spec 6.2): named server__tool, callable as tools.server.tool inside a Script.
import type { Tool, ToolOutput } from "../core/types.ts";
import { annotateDeskDiveOutput, decorateDeskDiveDescription } from "./deskdive-hints.ts";
import type { McpManager } from "./manager.ts";
import type { McpToolInfo } from "./types.ts";

export function mcpTool(mgr: McpManager, info: McpToolInfo): Tool {
  return {
    name: info.llmName,
    description: decorateDeskDiveDescription(info),
    inputSchema: info.inputSchema,
    category: "other",
    run: async (input, ctx) => {
      try {
        const r = await mgr.callTool(info.llmName, input, { signal: ctx.signal });
        const text = annotateDeskDiveOutput(info, r.text);
        const out: ToolOutput = { content: text, isError: r.isError };
        if (r.images.length) {
          if (ctx.imagesSupported === false) {
            const n = r.images.length;
            out.content = `${text}${text ? "\n" : ""}[${n} image${n === 1 ? "" : "s"} omitted: the current model cannot look at images]`;
          } else {
            out.images = r.images;
          }
        }
        return out;
      } catch (e) {
        return { content: `MCP tool ${info.llmName} failed: ${(e as Error)?.message ?? e}`, isError: true };
      }
    },
  };
}
