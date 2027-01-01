import { expect, test } from "bun:test";
import { annotateDeskDiveOutput, decorateDeskDiveDescription } from "../../src/mcp/deskdive-hints.ts";
import { mcpTool } from "../../src/mcp/tool.ts";
import type { McpToolInfo } from "../../src/mcp/types.ts";

const makeInfo = (overrides: Partial<McpToolInfo>): McpToolInfo => ({
  server: "deskdive",
  tool: "desktop_observe",
  llmName: "deskdive__desktop_observe",
  bindingName: "deskdive.desktop_observe",
  description: "Capture the desktop.",
  inputSchema: { type: "object" },
  ...overrides,
});

test("non-DeskDive MCP tools are left untouched", () => {
  const info = makeInfo({ server: "other", llmName: "other__desktop_observe", description: "Custom capture." });
  expect(decorateDeskDiveDescription(info)).toBe("Custom capture.");
  expect(annotateDeskDiveOutput(info, '{"pause_cause":"physical_takeover"}')).toBe('{"pause_cause":"physical_takeover"}');
});

test("DeskDive desktop_observe and session_resume descriptions include guidance without duplicating", () => {
  const observe = makeInfo({ tool: "desktop_observe", description: "Capture the desktop." });
  const decorated = decorateDeskDiveDescription(observe);
  expect(decorated).toContain("monitor_id");
  expect(decorated).toContain("max_size");
  expect(decorateDeskDiveDescription({ ...observe, description: decorated })).toBe(decorated);

  const resume = makeInfo({ tool: "session_resume", llmName: "deskdive__session_resume", description: "Check session status." });
  const decoratedResume = decorateDeskDiveDescription(resume);
  expect(decoratedResume).toContain("physical_takeover");
  expect(decoratedResume).toContain("DeskDive HUD");
  expect(decorateDeskDiveDescription({ ...resume, description: decoratedResume })).toBe(decoratedResume);

  const act = makeInfo({ tool: "desktop_act", llmName: "deskdive__desktop_act", description: "Perform an action." });
  expect(decorateDeskDiveDescription(act)).toBe("Perform an action.");
});

test("DeskDive outputs append a HUD resume note only when paused by physical input", () => {
  const act = makeInfo({ tool: "desktop_act", llmName: "deskdive__desktop_act" });
  expect(annotateDeskDiveOutput(act, '{"status":"ready"}')).toBe('{"status":"ready"}');
  const paused = annotateDeskDiveOutput(act, '{"status":"paused","pause_cause":"physical_takeover"}');
  expect(paused).toContain("DeskDive HUD");
  expect(paused).toContain("MCP cannot resume it");
  expect(annotateDeskDiveOutput(act, paused)).toBe(paused);

  const resume = makeInfo({ tool: "session_resume", llmName: "deskdive__session_resume" });
  expect(annotateDeskDiveOutput(resume, '{"state":"paused"}')).toContain("DeskDive HUD");
  expect(annotateDeskDiveOutput(resume, '{"state":"ready"}')).toBe('{"state":"ready"}');
});

test("mcpTool wires DeskDive description and paused output note end to end", async () => {
  const info = makeInfo({ tool: "desktop_observe", description: "Capture screen." });
  const fakeMgr = {
    callTool: async () => ({
      text: '{"pause_cause":"physical_takeover"}',
      isError: true,
      images: [],
    }),
  } as any;
  const tool = mcpTool(fakeMgr, info);
  expect(tool.description).toContain("monitor_id");
  const out = await tool.run({}, { cwd: process.cwd(), signal: undefined } as any);
  expect(out.isError).toBe(true);
  expect(out.content).toContain("physical_takeover");
  expect(out.content).toContain("DeskDive HUD");
});
