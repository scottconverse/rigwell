import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { tmpEnv } from "../storage/helpers.ts";
import { FAKE_PNG_BASE64 } from "../fakes/fake-mcp-core.ts";
import { contentImages, type McpManager, mcpTool } from "../../src/mcp/index.ts";
import type { ToolContext } from "../../src/core/types.ts";

const FAKE = path.resolve(import.meta.dir, "../fakes/fake-mcp-server.ts");
let env: ReturnType<typeof tmpEnv>;
let proj: string;
let mgr: McpManager | undefined;
beforeEach(() => { env = tmpEnv(); proj = path.join(env.root, "proj"); mkdirSync(path.join(proj, ".git"), { recursive: true }); });
afterEach(async () => { await mgr?.shutdown(); mgr = undefined; env.cleanup(); });

const ctx = (imagesSupported?: boolean): ToolContext =>
  ({ cwd: proj, sessionId: "mcp-images", readFiles: new Map(), signal: new AbortController().signal, imagesSupported });

test("contentImages keeps a PNG the provider accepts, re-encoded from the checked bytes", () => {
  const wrapped = FAKE_PNG_BASE64.replace(/(.{20})/g, "$1\n");
  expect(contentImages([{ type: "image", mimeType: "image/png", data: wrapped }]))
    .toEqual([{ type: "image", mediaType: "image/png", data: FAKE_PNG_BASE64 }]);
});

test("contentImages drops blocks that are not images, lie about their type, or are too large", () => {
  const notImage = Buffer.from("plain text, not an image").toString("base64");
  expect(contentImages([{ type: "text", text: "hello" }])).toEqual([]);
  expect(contentImages([{ type: "image", mimeType: "image/png", data: notImage }])).toEqual([]);
  expect(contentImages([{ type: "image", mimeType: "image/png" }])).toEqual([]);
  expect(contentImages([{ type: "image", mimeType: "image/png", data: "" }])).toEqual([]);
  expect(contentImages([{ type: "image", mimeType: "image/png", data: FAKE_PNG_BASE64 }], 8)).toEqual([]);
});

test("an image block from a server reaches the tool result as an ImageBlock", async () => {
  mgr = new (await import("../../src/mcp/index.ts")).McpManager({ cwd: proj });
  await mgr.start([{ name: "a", type: "stdio", command: process.execPath, args: [FAKE], env: { FAKE_MCP_NAME: "a" }, source: "session" }]);
  const info = mgr.tools().find((t) => t.llmName === "a__mixed");
  expect(info).toBeDefined();
  const r = await mcpTool(mgr, info!).run({}, ctx(true));
  expect(r.isError).toBeFalsy();
  expect(r.content).toContain("line1");
  expect(r.images).toEqual([{ type: "image", mediaType: "image/png", data: FAKE_PNG_BASE64 }]);
});

test("a model without image support gets the text and a note instead of the image", async () => {
  mgr = new (await import("../../src/mcp/index.ts")).McpManager({ cwd: proj });
  await mgr.start([{ name: "a", type: "stdio", command: process.execPath, args: [FAKE], env: { FAKE_MCP_NAME: "a" }, source: "session" }]);
  const info = mgr.tools().find((t) => t.llmName === "a__mixed")!;
  const r = await mcpTool(mgr, info).run({}, ctx(false));
  expect(r.images).toBeUndefined();
  expect(r.content).toContain("line1");
  expect(r.content).toContain("[1 image omitted: the current model cannot look at images]");
});

test("contentImages rejects oversized base64 before decoding and enforces count and total byte caps", () => {
  const pngBytes = Buffer.from(FAKE_PNG_BASE64, "base64").length;
  const paddedOversized = `${" ".repeat(1000)}${FAKE_PNG_BASE64}`;
  expect(contentImages([{ type: "image", mimeType: "image/png", data: "A".repeat(400) }], 8)).toEqual([]);
  expect(contentImages([{ type: "image", mimeType: "image/png", data: paddedOversized }], 8)).toEqual([]);
  expect(
    contentImages(
      Array.from({ length: 5 }, () => ({ type: "image", mimeType: "image/png", data: FAKE_PNG_BASE64 })),
      pngBytes * 2,
      { maxImages: 2, maxTotalBytes: pngBytes * 10 },
    ),
  ).toHaveLength(2);
  expect(
    contentImages(
      Array.from({ length: 4 }, () => ({ type: "image", mimeType: "image/png", data: FAKE_PNG_BASE64 })),
      pngBytes * 2,
      { maxImages: 10, maxTotalBytes: pngBytes * 2 },
    ),
  ).toHaveLength(2);
});

test("a text-only tool result carries no images", async () => {
  mgr = new (await import("../../src/mcp/index.ts")).McpManager({ cwd: proj });
  await mgr.start([{ name: "a", type: "stdio", command: process.execPath, args: [FAKE], env: { FAKE_MCP_NAME: "a" }, source: "session" }]);
  const info = mgr.tools().find((t) => t.llmName === "a__echo")!;
  const r = await mcpTool(mgr, info).run({ text: "hi" }, ctx(true));
  expect(r.content).toBe("hi");
  expect(r.images).toBeUndefined();
});
