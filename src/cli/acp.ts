// Agent Client Protocol (ACP) JSON-RPC 2.0 server over stdio, backed by Rigwell's createConnection.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AutonomyLevel, InteractionMode } from "../core/types.ts";
import { createConnection, type ConnectionOptions } from "../daemon/connection.ts";
import { encodeLine, ErrorCodes, RpcError } from "../protocol/rpc.ts";
import { ensureProjectDir, resolveProjectIdentity } from "../memory/project.ts";
import { memoryMethods } from "../memory/methods.ts";
import type { ExecModeArgs } from "./exec-modes.ts";

export const ACP_PROTOCOL_VERSION = 1;

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const RIGWELL_VERSION = readVersion();

export interface AcpServerOptions {
  cwd?: string;
  settings?: string;
  auto?: AutonomyLevel;
  skip?: boolean;
  model?: string;
  machine?: string;
  retryBaseDelayMs?: number;
  log?: (msg: string) => void;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface SessionHandle {
  sessionId: string;
  cwd: string;
  conn: ReturnType<typeof createConnection>;
  call: (method: string, params: Record<string, unknown>) => Promise<any>;
  turnResolvers: Array<(reason: string) => void>;
}

const INTERACTION_MODES: readonly InteractionMode[] = ["auto", "spec", "mission"];
const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ["off", "low", "medium", "high"];

export const AVAILABLE_MODES = [
  { id: "auto", name: "Auto", description: "Default autonomous coding mode" },
  { id: "spec", name: "Spec", description: "Read-only planning and specification mode" },
  { id: "mission", name: "Mission", description: "Multi-step mission execution mode" },
  { id: "off", name: "Read-only (off)", description: "Autonomy off — read-only tools only" },
  { id: "low", name: "Low autonomy", description: "Low autonomy — confirm edits and commands" },
  { id: "medium", name: "Medium autonomy", description: "Medium autonomy — auto-approve low-risk actions" },
  { id: "high", name: "High autonomy", description: "High autonomy — auto-approve most actions" },
] as const;

/** Map Rigwell's turn completion reason to an ACP stopReason. */
export function mapStopReason(reason: string): string {
  switch (reason) {
    case "completed":
      return "end_turn";
    case "interrupted":
    case "cancelled":
      return "cancelled";
    case "max_turns":
    case "max_tokens":
      return "max_tokens";
    default:
      return reason || "end_turn";
  }
}

/** Extract Rigwell `add_user_message` params from an ACP `session/prompt` request. */
function parseAcpPrompt(p: Record<string, unknown>): Record<string, unknown> {
  if (typeof p.prompt === "string" && p.prompt.trim()) {
    return { text: p.prompt };
  }
  if (typeof p.text === "string" && p.text.trim()) {
    return { text: p.text };
  }
  if (Array.isArray(p.prompt) && p.prompt.length > 0) {
    const blocks: Array<Record<string, unknown>> = [];
    for (const item of p.prompt) {
      if (!item || typeof item !== "object") continue;
      const b = item as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        blocks.push({ type: "text", text: b.text });
      } else if (b.type === "image" && typeof b.data === "string" && typeof b.mimeType === "string") {
        blocks.push({ type: "image", data: b.data, mediaType: b.mimeType });
      } else if (b.type === "resource" && b.resource && typeof b.resource === "object") {
        const res = b.resource as Record<string, unknown>;
        if (typeof res.text === "string") {
          const uri = typeof res.uri === "string" ? res.uri : "resource";
          blocks.push({ type: "text", text: `<resource uri="${uri}">\n${res.text}\n</resource>` });
        }
      }
    }
    if (blocks.length > 0) {
      if (blocks.every((b) => b.type === "text")) {
        return { text: blocks.map((b) => String(b.text)).join("\n") };
      }
      return { content: blocks };
    }
  }
  throw new RpcError(ErrorCodes.INVALID_PARAMS, "prompt is required");
}

/** Translate an ACP `session/request_permission` response into Rigwell's `PermissionAnswer`. */
function toRigwellPermissionAnswer(acpResult: unknown): Record<string, unknown> {
  if (!acpResult || typeof acpResult !== "object") {
    return { selectedOption: "cancel" };
  }
  const r = acpResult as Record<string, unknown>;
  if (typeof r.selectedOption === "string") return { selectedOption: r.selectedOption };
  const outcome = r.outcome as Record<string, unknown> | undefined;
  if (outcome && typeof outcome === "object") {
    if (outcome.outcome === "cancelled") return { selectedOption: "cancel" };
    if (outcome.outcome === "selected" && typeof outcome.optionId === "string") {
      return { selectedOption: outcome.optionId };
    }
  }
  return { selectedOption: "cancel" };
}

/** Format `modes` and `models` metadata for ACP session responses. */
function formatSessionMeta(initResult: Record<string, unknown>) {
  const settings = (initResult.settings ?? {}) as Record<string, unknown>;
  const availableModels = Array.isArray(initResult.availableModels)
    ? (initResult.availableModels as Array<Record<string, unknown>>).map((m) => ({
        modelId: String(m.id ?? m.modelId ?? ""),
        name: String(m.displayName ?? m.name ?? m.id ?? ""),
        ...(m.description ? { description: String(m.description) } : {}),
      }))
    : [];
  return {
    modes: {
      currentModeId: String(settings.interactionMode ?? "auto"),
      availableModes: AVAILABLE_MODES.map((m) => ({ ...m })),
    },
    models: {
      currentModelId: String(settings.modelId ?? ""),
      availableModels,
    },
  };
}

/** Create an in-process ACP JSON-RPC 2.0 server backed by Rigwell connections. */
export function createAcpServer(write: (line: string) => void, opts: AcpServerOptions = {}) {
  const log = opts.log ?? ((m: string) => process.stderr.write(m + "\n"));
  const defaultCwd = resolve(opts.cwd ?? process.cwd());
  const sessions = new Map<string, SessionHandle>();
  const pendingClientRequests = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let clientReqN = 0;
  let buf = "";
  let closed = false;

  const sendRaw = (msg: unknown) => {
    if (closed) return;
    write(encodeLine(msg));
  };

  const sendResponse = (id: string | number | null, result: unknown) => {
    sendRaw({ jsonrpc: "2.0", id, result });
  };

  const sendError = (id: string | number | null, code: number, message: string, data?: unknown) => {
    sendRaw({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
  };

  const sendNotification = (method: string, params: Record<string, unknown>) => {
    sendRaw({ jsonrpc: "2.0", method, params });
  };

  const requestClient = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = `acp-srv-${++clientReqN}`;
    return new Promise((resolveReq, rejectReq) => {
      if (closed) return rejectReq(new RpcError(ErrorCodes.SESSION_DISCONNECTED, "ACP server closed"));
      pendingClientRequests.set(id, { resolve: resolveReq, reject: rejectReq });
      sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  };

  /** Open a Rigwell connection wired to forward notifications and permission requests to ACP. */
  function openConnection(getSessionId: () => string, canPrompt = true) {
    let reqN = 0;
    const waiters = new Map<string, (m: any) => void>();
    const turnResolvers: Array<(reason: string) => void> = [];
    const emittedToolCalls = new Map<string, { name: string; input: Record<string, unknown>; emittedWithInput: boolean; emittedAny: boolean }>();

    const connOpts: ConnectionOptions = {
      canPrompt,
      runtimeSettingsPath: opts.settings,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      log,
      forced: {
        autonomyLevel: opts.auto,
        skipPermissions: opts.skip || undefined,
        modelId: opts.model,
        machine: opts.machine,
      },
    };

    let conn!: ReturnType<typeof createConnection>;
    conn = createConnection((line) => {
      for (const raw of line.split("\n")) {
        if (!raw.trim()) continue;
        let m: any;
        try {
          m = JSON.parse(raw);
        } catch {
          continue;
        }
        if (m.type === "response") {
          const w = waiters.get(m.id);
          if (w) {
            waiters.delete(m.id);
            w(m);
          }
          continue;
        }
        // Server -> Client request from Rigwell (e.g. rigwell.request_permission)
        if (m.type === "request" && typeof m.method === "string") {
          const rigReqId = m.id;
          const sid = getSessionId();
          if (m.method === "rigwell.request_permission") {
            const p = (m.params ?? {}) as Record<string, unknown>;
            const options = Array.isArray(p.options)
              ? p.options
              : [
                  { optionId: "proceed_once", name: "Allow once", kind: "allow_once" },
                  { optionId: "proceed_always", name: "Allow always", kind: "allow_always" },
                  { optionId: "cancel", name: "Reject", kind: "reject_once" },
                ];
            void requestClient("session/request_permission", {
              sessionId: sid,
              requestId: p.requestId,
              toolCall: p.toolUses ?? p.toolUse ?? p,
              options,
            })
              .then((ans) => {
                conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "response", id: rigReqId, result: toRigwellPermissionAnswer(ans) }) + "\n");
              })
              .catch(() => {
                conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "response", id: rigReqId, result: { selectedOption: "cancel" } }) + "\n");
              });
          } else if (m.method === "rigwell.request_trust") {
            conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "response", id: rigReqId, result: { trust: false, remember: false } }) + "\n");
          } else {
            conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "response", id: rigReqId, result: { cancelled: true, answers: [] } }) + "\n");
          }
          continue;
        }
        // Session notifications -> ACP `session/update`
        if (m.type === "notification" && m.method === "rigwell.session_notification") {
          const sid = String(m.params?.sessionId ?? getSessionId());
          const n = m.params?.notification as Record<string, unknown> | undefined;
          if (!n) continue;
          if (n.type === "assistant_text_delta") {
            sendNotification("session/update", {
              sessionId: sid,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: String(n.textDelta ?? "") },
                ...(n.messageId ? { messageId: n.messageId } : {}),
              },
            });
          } else if (n.type === "tool_call" && n.toolUse && typeof n.toolUse === "object") {
            const tu = n.toolUse as { id?: string; name?: string; input?: Record<string, unknown> };
            if (!tu.id) continue;
            const input = (tu.input && typeof tu.input === "object" ? tu.input : {}) as Record<string, unknown>;
            const hasInput = Object.keys(input).length > 0;
            const prev = emittedToolCalls.get(tu.id);
            if (!prev) {
              emittedToolCalls.set(tu.id, { name: String(tu.name ?? ""), input, emittedWithInput: false, emittedAny: false });
            } else {
              if (tu.name) prev.name = tu.name;
              if (hasInput) prev.input = input;
            }
            const cur = emittedToolCalls.get(tu.id)!;
            if (hasInput && !cur.emittedWithInput) {
              cur.emittedWithInput = true;
              cur.emittedAny = true;
              sendNotification("session/update", {
                sessionId: sid,
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: tu.id,
                  title: cur.name,
                  name: cur.name,
                  rawInput: cur.input,
                  status: "in_progress",
                },
              });
            }
          } else if (n.type === "tool_result" && typeof n.toolUseId === "string") {
            const cur = emittedToolCalls.get(n.toolUseId);
            if (cur && !cur.emittedAny) {
              cur.emittedAny = true;
              sendNotification("session/update", {
                sessionId: sid,
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: n.toolUseId,
                  title: cur.name,
                  name: cur.name,
                  rawInput: cur.input,
                  status: "in_progress",
                },
              });
            }
            const text = typeof n.content === "string" ? n.content : JSON.stringify(n.content ?? "");
            sendNotification("session/update", {
              sessionId: sid,
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: n.toolUseId,
                status: n.isError ? "failed" : "completed",
                isError: Boolean(n.isError),
                content: [{ type: "content", content: { type: "text", text } }],
              },
            });
          } else if (n.type === "agent_turn_completed") {
            const reason = String(n.reason ?? "completed");
            sendNotification("session/update", {
              sessionId: sid,
              update: {
                sessionUpdate: "turn_completed",
                reason,
                stopReason: mapStopReason(reason),
                ...(typeof n.durationMs === "number" ? { durationMs: n.durationMs } : {}),
                ...(n.tokenUsage ? { tokenUsage: n.tokenUsage } : {}),
              },
            });
            const resolver = turnResolvers.shift();
            resolver?.(reason);
          }
        }
      }
    }, connOpts);

    const call = async (method: string, params: Record<string, unknown>): Promise<any> => {
      const id = `acp-rig-${++reqN}`;
      const res = await new Promise<any>((resolveCall) => {
        waiters.set(id, resolveCall);
        conn.peer.feed(JSON.stringify({ jsonrpc: "2.0", type: "request", id, method: `rigwell.${method}`, params }) + "\n");
      });
      if (res.error) {
        throw new RpcError(res.error.code ?? ErrorCodes.INTERNAL_ERROR, res.error.message ?? "Rigwell error", res.error.data);
      }
      return res.result;
    };

    return { conn, call, turnResolvers };
  }

  function requireSession(p: Record<string, unknown>): SessionHandle {
    const sid = p.sessionId;
    if (typeof sid !== "string" || !sid) {
      throw new RpcError(ErrorCodes.INVALID_PARAMS, "sessionId is required");
    }
    const handle = sessions.get(sid);
    if (!handle) {
      throw new RpcError(ErrorCodes.ENTITY_NOT_FOUND, `Session not found: ${sid}`);
    }
    return handle;
  }

  async function openExistingSession(sessionId: string, cwd: string): Promise<{ handle: SessionHandle; result: Record<string, unknown> }> {
    let activeId = sessionId;
    const { conn, call, turnResolvers } = openConnection(() => activeId, true);
    try {
      const result = (await call("load_session", { sessionId, cwd })) as Record<string, unknown>;
      activeId = String(result.sessionId ?? sessionId);
      const handle: SessionHandle = {
        sessionId: activeId,
        cwd: typeof result.cwd === "string" ? result.cwd : cwd,
        conn,
        call,
        turnResolvers,
      };
      sessions.set(activeId, handle);
      return { handle, result };
    } catch (e) {
      await conn.shutdown();
      throw e;
    }
  }

  async function memoryRpc(handle: SessionHandle, name: string, p: Record<string, unknown>): Promise<unknown> {
    const identity = resolveProjectIdentity(handle.cwd);
    if (!identity) throw new RpcError(ErrorCodes.INVALID_PARAMS, "This session's folder has no project memory identity");
    const { dir } = ensureProjectDir(identity);
    void dir;
    const methods = memoryMethods();
    const fn = methods[name];
    if (!fn) throw new RpcError(ErrorCodes.INVALID_PARAMS, `Unknown memory method: ${name}`);
    return fn({ ...p, scopeKind: "project", scopeId: identity.id });
  }

  async function handleMethod(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "memory/scopes":
        return memoryRpc(requireSession(p), "memory_scopes", p);
      case "memory/list":
        return memoryRpc(requireSession(p), "memory_list", p);
      case "memory/search":
        return memoryRpc(requireSession(p), "memory_search", p);
      case "memory/read":
        return memoryRpc(requireSession(p), "memory_read", p);
      case "memory/audit":
        return memoryRpc(requireSession(p), "memory_audit", p);
      case "memory/write":
        return memoryRpc(requireSession(p), "memory_write", p);
      case "memory/edit":
        return memoryRpc(requireSession(p), "memory_edit", p);
      case "memory/delete":
        return memoryRpc(requireSession(p), "memory_delete", p);
      case "memory/trash":
        return memoryRpc(requireSession(p), "memory_trash", p);
      case "memory/restore":
        return memoryRpc(requireSession(p), "memory_restore", p);
      case "initialize": {
        const clientVer = typeof p.protocolVersion === "number" ? p.protocolVersion : ACP_PROTOCOL_VERSION;
        return {
          protocolVersion: Math.min(clientVer, ACP_PROTOCOL_VERSION),
          agentInfo: { name: "rigwell", version: RIGWELL_VERSION },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, embeddedContext: true },
            sessionCapabilities: {
              list: {},
              resume: {},
              fork: {},
              close: {},
            },
          },
        };
      }

      case "session/new": {
        const cwd = typeof p.cwd === "string" && p.cwd ? resolve(p.cwd) : defaultCwd;
        let activeId = "";
        const { conn, call, turnResolvers } = openConnection(() => activeId, true);
        try {
          const initParams: Record<string, unknown> = { machineId: "default", cwd };
          if (typeof p.modelId === "string" && p.modelId) initParams.modelId = p.modelId;
          if (typeof p.title === "string" && p.title) initParams.title = p.title;
          if (typeof p.autonomyLevel === "string") initParams.autonomyLevel = p.autonomyLevel;
          if (typeof p.modeId === "string") {
            if ((INTERACTION_MODES as readonly string[]).includes(p.modeId)) {
              initParams.interactionMode = p.modeId;
            } else if ((AUTONOMY_LEVELS as readonly string[]).includes(p.modeId)) {
              initParams.autonomyLevel = p.modeId;
            }
          }
          if (Array.isArray(p.mcpServers)) initParams.mcpServers = p.mcpServers;

          const result = (await call("initialize_session", initParams)) as Record<string, unknown>;
          activeId = String(result.sessionId);
          sessions.set(activeId, { sessionId: activeId, cwd, conn, call, turnResolvers });
          return { sessionId: activeId, ...formatSessionMeta(result) };
        } catch (e) {
          await conn.shutdown();
          throw e;
        }
      }

      case "session/load":
      case "session/resume": {
        const sid = p.sessionId;
        if (typeof sid !== "string" || !sid) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "sessionId is required");
        }
        const existing = sessions.get(sid);
        if (existing && method === "session/resume") {
          const snap = (await existing.call("owned_session_snapshot", {})) as Record<string, unknown>;
          return { sessionId: existing.sessionId, ...formatSessionMeta(snap) };
        }
        if (existing) {
          await existing.conn.shutdown();
          sessions.delete(sid);
        }
        const cwd = typeof p.cwd === "string" && p.cwd ? resolve(p.cwd) : defaultCwd;
        const { handle, result } = await openExistingSession(sid, cwd);
        return { sessionId: handle.sessionId, ...formatSessionMeta(result) };
      }

      case "session/fork": {
        const sid = p.sessionId;
        if (typeof sid !== "string" || !sid) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "sessionId is required");
        }
        const cwd = typeof p.cwd === "string" && p.cwd ? resolve(p.cwd) : defaultCwd;
        let source = sessions.get(sid);
        let openedTemp = false;
        if (!source) {
          const opened = await openExistingSession(sid, cwd);
          source = opened.handle;
          openedTemp = true;
        }
        try {
          const forkParams: Record<string, unknown> = {};
          if (typeof p.title === "string") forkParams.title = p.title;
          const forked = (await source.call("fork_session", forkParams)) as { newSessionId: string };
          const { handle, result } = await openExistingSession(forked.newSessionId, source.cwd);
          return { sessionId: handle.sessionId, ...formatSessionMeta(result) };
        } finally {
          if (openedTemp && source) {
            await source.conn.shutdown();
            sessions.delete(sid);
          }
        }
      }

      case "session/list": {
        const { conn, call } = openConnection(() => "", false);
        try {
          const listParams: Record<string, unknown> = {};
          if (typeof p.cwd === "string" && p.cwd) listParams.cwd = resolve(p.cwd);
          if (typeof p.limit === "number") listParams.limit = p.limit;
          if (typeof p.includeArchived === "boolean") listParams.includeArchived = p.includeArchived;
          const res = (await call("list_sessions", listParams)) as { sessions: unknown[] };
          return { sessions: res.sessions ?? [] };
        } finally {
          await conn.shutdown();
        }
      }

      case "session/prompt": {
        const handle = requireSession(p);
        const msgParams = parseAcpPrompt(p);
        const finished = new Promise<string>((resolveTurn) => {
          handle.turnResolvers.push(resolveTurn);
        });
        await handle.call("add_user_message", msgParams);
        const reason = await finished;
        await handle.call("settle_session", {});
        return { stopReason: mapStopReason(reason) };
      }

      case "session/cancel": {
        const handle = requireSession(p);
        await handle.call("interrupt_session", { discardQueuedMessages: true });
        return {};
      }

      case "session/close": {
        const handle = requireSession(p);
        sessions.delete(handle.sessionId);
        try {
          await handle.call("close_session", { reason: typeof p.reason === "string" ? p.reason : "other" });
        } finally {
          await handle.conn.shutdown();
        }
        return {};
      }

      case "session/set_mode": {
        const handle = requireSession(p);
        const modeId = p.modeId;
        if (typeof modeId !== "string" || !modeId) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "modeId is required");
        }
        if ((INTERACTION_MODES as readonly string[]).includes(modeId)) {
          await handle.call("update_session_settings", { interactionMode: modeId });
        } else if ((AUTONOMY_LEVELS as readonly string[]).includes(modeId)) {
          await handle.call("update_session_settings", { autonomyLevel: modeId });
        } else {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, `Unknown modeId: ${modeId}`);
        }
        return { modeId };
      }

      case "session/set_model": {
        const handle = requireSession(p);
        const modelId = p.modelId;
        if (typeof modelId !== "string" || !modelId) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "modelId is required");
        }
        await handle.call("update_session_settings", { modelId });
        return { modelId };
      }

      case "session/set_title": {
        const handle = requireSession(p);
        const title = p.title;
        if (typeof title !== "string" || !title.trim()) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "title must be a non-empty string");
        }
        await handle.call("rename_session", { title: title.trim() });
        return { title: title.trim() };
      }

      default:
        throw new RpcError(ErrorCodes.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  function handleLine(line: string) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: any;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      sendError(null, ErrorCodes.PARSE_ERROR, "Parse error");
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      sendError(null, ErrorCodes.INVALID_REQUEST, "Invalid Request");
      return;
    }

    // Response from ACP client to one of our server->client requests (e.g. session/request_permission)
    if (msg.method === undefined && msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const resp = msg as JsonRpcResponse;
      const pending = pendingClientRequests.get(String(resp.id));
      if (pending) {
        pendingClientRequests.delete(String(resp.id));
        if (resp.error) {
          pending.reject(new RpcError(resp.error.code, resp.error.message, resp.error.data));
        } else {
          pending.resolve(resp.result);
        }
      }
      return;
    }

    const req = msg as JsonRpcRequest;
    if (typeof req.method !== "string") {
      sendError(req.id ?? null, ErrorCodes.INVALID_REQUEST, "method must be a string");
      return;
    }
    const isNotification = req.id === undefined;
    const params = req.params && typeof req.params === "object" && !Array.isArray(req.params) ? req.params : {};

    void handleMethod(req.method, params).then(
      (result) => {
        if (!isNotification) sendResponse(req.id ?? null, result);
      },
      (err) => {
        if (isNotification) {
          log(`[acp] notification ${req.method} failed: ${(err as Error).message}`);
          return;
        }
        if (err instanceof RpcError) {
          sendError(req.id ?? null, err.code, err.message, err.data);
        } else {
          sendError(req.id ?? null, ErrorCodes.INTERNAL_ERROR, (err as Error)?.message ?? String(err));
        }
      },
    );
  }

  return {
    /** Feed raw NDJSON text from stdin or a test harness. */
    feed(chunk: string) {
      if (closed) return;
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        handleLine(line);
      }
    },
    /** Active ACP session IDs (useful for diagnostics and tests). */
    activeSessionIds(): string[] {
      return [...sessions.keys()];
    },
    /** Gracefully close all active sessions and reject pending client requests. */
    async shutdown() {
      if (closed) return;
      closed = true;
      for (const p of pendingClientRequests.values()) {
        p.reject(new RpcError(ErrorCodes.SESSION_DISCONNECTED, "ACP server shutting down"));
      }
      pendingClientRequests.clear();
      const handles = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(handles.map((h) => h.conn.shutdown()));
    },
  };
}

/** Run the ACP JSON-RPC 2.0 server over stdin/stdout until EOF or signal. */
export async function runAcpStdio(args: Partial<ExecModeArgs> = {}): Promise<number> {
  const write = args.stdout ?? ((line: string) => process.stdout.write(line));
  const log = args.log ?? ((m: string) => process.stderr.write(m + "\n"));
  const server = createAcpServer(write, {
    cwd: args.cwd,
    settings: args.settings,
    auto: args.auto,
    skip: args.skip,
    model: args.model,
    machine: args.machine,
    retryBaseDelayMs: args.retryBaseDelayMs,
    log,
  });

  const dec = new TextDecoder();
  try {
    if (typeof args.stdin === "string") {
      server.feed(args.stdin.endsWith("\n") ? args.stdin : args.stdin + "\n");
    } else {
      const source: AsyncIterable<Uint8Array | string> = args.stdin ?? (Bun.stdin.stream() as AsyncIterable<Uint8Array>);
      for await (const chunk of source) {
        server.feed(typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true }));
      }
    }
  } finally {
    await server.shutdown();
  }
  return 0;
}
