// One MCP client: initialize, tools/list, tools/call over a Connection.
import type { ImageBlock } from "../core/types.ts";
import { MAX_IMAGE_BYTES, sniffImage } from "../core/images.ts";
import { McpAuthRequired } from "./auth.ts";
import { createConnection, McpRpcError, type Connection } from "./transport.ts";
import type { McpCallResult, McpServerConfig, McpToolDef } from "./types.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Flatten MCP content blocks to text (spec: content blocks to text). */
export function contentToText(content: unknown, structured?: unknown): string {
  const parts: string[] = [];
  for (const b of Array.isArray(content) ? content : []) {
    if (!b || typeof b !== "object") continue;
    const blk = b as Record<string, any>;
    switch (blk.type) {
      case "text": parts.push(String(blk.text ?? "")); break;
      case "image": parts.push(`[image: ${blk.mimeType ?? "unknown type"}, ${String(blk.data ?? "").length} base64 chars]`); break;
      case "audio": parts.push(`[audio: ${blk.mimeType ?? "unknown type"}]`); break;
      case "resource_link": parts.push(`[resource: ${blk.uri ?? blk.name ?? ""}${blk.description ? " - " + blk.description : ""}]`); break;
      case "resource": {
        const r = blk.resource ?? {};
        parts.push(typeof r.text === "string" ? r.text : `[resource: ${r.uri ?? ""}${r.mimeType ? " (" + r.mimeType + ")" : ""}]`);
        break;
      }
      default: parts.push(JSON.stringify(blk));
    }
  }
  if (!parts.length && structured !== undefined) return JSON.stringify(structured);
  return parts.join("\n");
}

export const MAX_MCP_IMAGES = 10;
export const MAX_MCP_TOTAL_IMAGE_BYTES = MAX_IMAGE_BYTES * 4;

/**
 * The image blocks of an MCP result, as ImageBlocks the model can see. A block is kept only when its bytes are a
 * PNG, JPEG, GIF or WebP the provider accepts and no larger than `limitBytes`; anything else stays text only.
 */
export function contentImages(
  content: unknown,
  limitBytes = MAX_IMAGE_BYTES,
  opts?: { maxImages?: number; maxTotalBytes?: number },
): ImageBlock[] {
  const out: ImageBlock[] = [];
  const maxImages = opts?.maxImages ?? MAX_MCP_IMAGES;
  const maxTotalBytes = opts?.maxTotalBytes ?? Math.max(limitBytes, MAX_MCP_TOTAL_IMAGE_BYTES);
  const maxEncodedLen = Math.ceil(limitBytes / 3) * 4 + 4;
  let totalBytes = 0;
  for (const b of Array.isArray(content) ? content : []) {
    if (out.length >= maxImages) break;
    if (!b || typeof b !== "object") continue;
    const blk = b as Record<string, any>;
    if (blk.type !== "image" || typeof blk.data !== "string" || !blk.data) continue;
    if (blk.data.length > maxEncodedLen * 2) continue;
    const compact = blk.data.replace(/\s+/g, "");
    if (!compact || compact.length > maxEncodedLen) continue;
    const bytes = Buffer.from(compact, "base64");
    if (!bytes.length || bytes.length > limitBytes) continue;
    if (totalBytes + bytes.length > maxTotalBytes) continue;
    const mediaType = sniffImage(bytes);
    if (!mediaType) continue;
    // Re-encoded from the checked bytes, so the declaration and the payload cannot disagree.
    out.push({ type: "image", mediaType, data: bytes.toString("base64") });
    totalBytes += bytes.length;
  }
  return out;
}

export class McpClient {
  private conn: Connection;
  serverInfo?: { name?: string; version?: string };
  /** Fires when the transport drops on its own after connect. */
  onClose?: (reason: string) => void;

  constructor(public cfg: McpServerConfig, opts: { cwd?: string; connection?: Connection } = {}) {
    this.conn = opts.connection ?? createConnection(cfg, opts.cwd);
    this.conn.onClose = (r) => this.onClose?.(r);
  }

  /** Start the transport and run the initialize handshake. */
  async connect(timeoutMs = 30000): Promise<void> {
    try {
      await this.conn.start();
      const r = await this.conn.request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "rigwell", version: "0.1.0" },
      }, timeoutMs);
      this.serverInfo = r?.serverInfo;
      await this.conn.notify("notifications/initialized");
    } catch (e) {
      const tail = this.conn.stderrTail?.();
      await this.conn.close().catch(() => {});
      if (e instanceof McpAuthRequired) throw e;
      const msg = (e as Error).message;
      throw new McpRpcError(tail && !msg.includes(tail) ? `${msg}: ${tail}` : msg);
    }
  }

  async listTools(timeoutMs = 30000): Promise<McpToolDef[]> {
    const out: McpToolDef[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await this.conn.request("tools/list", cursor ? { cursor } : {}, timeoutMs);
      for (const t of r?.tools ?? []) if (t && typeof t.name === "string") out.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown>, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<McpCallResult> {
    const r = await this.conn.request("tools/call", { name, arguments: args }, opts.timeoutMs ?? 300000, opts.signal);
    const content = Array.isArray(r?.content) ? r.content : [];
    return { text: contentToText(content, r?.structuredContent), isError: r?.isError === true, content, images: contentImages(content) };
  }

  close(): Promise<void> { return this.conn.close(); }
}
