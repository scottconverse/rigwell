#!/usr/bin/env bun
// OpenCode external harness for `rigwell eval`. Speaks Rigwell's stream-JSONRPC on stdout.

import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ADAPTER_VERSION,
  OPENCODE_VERSION,
  buildConfig,
  initializeParameters,
  loadProfile,
  modelReference,
  parseArguments,
  type ExecArguments,
} from "./profile";
import { createHost, type Host } from "./host";
import { lines, parseRequest, sendProtocolError, sendResponse, sendNotification, type AdapterIo, type JsonRpcRequest } from "./protocol";
import { EvalSession } from "./session";

const io: AdapterIo = {
  write(text) {
    process.stdout.write(text);
  },
  error(text) {
    process.stderr.write(text.endsWith("\n") ? text : text + "\n");
  },
};

function methodName(method: string): string | undefined {
  for (const name of ["initialize_session", "add_user_message", "close_session"]) {
    if (method === name) return name;
    if (method.endsWith("." + name)) {
      const prefix = method.slice(0, -(name.length + 1));
      if (/^[a-z][a-z0-9_.-]*$/i.test(prefix)) return name;
    }
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve_) => setTimeout(resolve_, ms));
}

function privateDataDir(arguments_: ExecArguments, configured: string | undefined): string {
  if (configured === undefined) return join(tmpdir(), "rigwell-opencode-" + randomUUID());
  return isAbsolute(configured) ? configured : resolve(dirname(arguments_.settingsPath), configured);
}

function eventLogPath(dataDir: string): string {
  const configured = process.env.RIGWELL_OPENCODE_EVENT_LOG;
  if (!configured) return join(dataDir, "adapter-events.jsonl");
  const path = isAbsolute(configured) ? configured : resolve(configured);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

async function closeHost(host: Host | undefined, dataDir: string, keep: boolean): Promise<void> {
  if (host) await Promise.race([host.close(), sleep(5000)]).catch(() => undefined);
  if (!keep) {
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      io.error("Could not remove the OpenCode data directory: " + String(error));
    }
  }
}

async function main(): Promise<number> {
  // OpenCode libraries use console for diagnostics; stdout belongs to the protocol.
  console.log = (...values: unknown[]) => console.error(...values);
  console.info = (...values: unknown[]) => console.error(...values);
  console.debug = (...values: unknown[]) => console.error(...values);

  let arguments_: ExecArguments;
  try {
    const parsed = parseArguments(Bun.argv.slice(2));
    if (parsed.kind === "version") {
      io.write(ADAPTER_VERSION + " (OpenCode SDK " + OPENCODE_VERSION + ")\n");
      return 0;
    }
    arguments_ = parsed;
  } catch (error) {
    io.error(String(error instanceof Error ? error.message : error));
    return 2;
  }

  const requestLines = lines(Bun.stdin.stream() as unknown as AsyncIterable<Uint8Array>);
  const first = await requestLines.next();
  if (first.done) return 0;
  let firstRequest: JsonRpcRequest;
  try {
    firstRequest = parseRequest(first.value);
  } catch (error) {
    io.error(String(error));
    return 2;
  }
  if (methodName(firstRequest.method) !== "initialize_session") {
    sendProtocolError(io, firstRequest.id, "The first request must be initialize_session");
    return 2;
  }

  let host: Host | undefined;
  let dataDir = "";
  let keep = false;
  let shuttingDown = false;
  let session: EvalSession | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const shutdown = async (code: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (closeTimer) clearTimeout(closeTimer);
    if (session) await session.stop();
    await closeHost(host, dataDir, keep);
    process.exit(code);
  };

  process.once("SIGTERM", () => void shutdown(143));
  process.once("SIGINT", () => void shutdown(130));

  try {
    const profile = loadProfile(arguments_.settingsPath, arguments_.modelID);
    const initialized = initializeParameters(arguments_, firstRequest.params ?? {});
    dataDir = privateDataDir(arguments_, profile.dataDir);
    keep = profile.dataDir !== undefined;
    mkdirSync(dataDir, { recursive: true });
    const config = buildConfig(profile, initialized.effort);
    host = await createHost(profile, { config, dataDir });
    const created = await host.client.sessions.create({
      title: "Rigwell eval",
      model: modelReference(profile),
      permissions: profile.permissions,
    });
    const sessionID = created.id;
    if (typeof sessionID !== "string" || !sessionID) throw new Error("OpenCode did not return a session id");
    session = new EvalSession({
      client: host.client,
      io,
      sessionID,
      logPath: eventLogPath(dataDir),
      model: profile.model,
      cwd: arguments_.cwd,
    });
    session.start();
    sendResponse(io, firstRequest.id, { sessionId: sessionID });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendProtocolError(io, firstRequest.id, message);
    await closeHost(host, dataDir, keep);
    return 2;
  }

  try {
    for await (const line of requestLines) {
      let request: JsonRpcRequest;
      try {
        request = parseRequest(line);
      } catch (error) {
        io.error(String(error));
        continue;
      }
      const name = methodName(request.method);
      if (name === "close_session") {
        if (closeTimer) clearTimeout(closeTimer);
        sendResponse(io, request.id, {});
        await shutdown(0);
        return 0;
      }
      if (name === "add_user_message") {
        const text = request.params?.text;
        if (typeof text !== "string") {
          sendProtocolError(io, request.id, "add_user_message requires a text string");
          continue;
        }
        sendResponse(io, request.id, {});
        void (async () => {
          const active = session!;
          let result: Awaited<ReturnType<EvalSession["runTurn"]>>;
          try {
            result = await active.runTurn(text);
          } catch (error) {
            io.error("Turn failed: " + String(error));
            result = { reason: "error" as const, cumulative: { inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0 } };
          }
          sendNotification(io, {
            type: "agent_turn_completed",
            reason: result.reason,
            cumulativeTokenUsage: result.cumulative,
          });
          // Rigwell sends close_session next. If it does not arrive, leave on our own.
          closeTimer = setTimeout(() => void shutdown(0), 10_000);
        })();
        continue;
      }
      sendProtocolError(io, request.id, "Unsupported request method: " + request.method);
    }
    await shutdown(0);
    return 0;
  } catch (error) {
    io.error(String(error));
    await shutdown(2);
    return 2;
  }
}

const code = await main();
if (code !== 0) process.exit(code);
