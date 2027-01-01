// Rigwell-side guidance for upstream DeskDive v0.5.2 MCP tools.
// Upstream defaults desktop_observe to the full virtual desktop and pauses on local input
// (physical_takeover) with resume available only from the local HUD.
import type { McpToolInfo } from "./types.ts";

const OBSERVE_HINT =
  "On multi-monitor setups, pass both monitor_id (from the observation's monitor list) and max_size (for example [1280, 720]) so capture is scoped to one monitor instead of squashing the whole virtual desktop.";

const RESUME_HINT =
  "When paused by physical mouse or keyboard input (physical_takeover), MCP cannot resume the session; ask the user to click Resume in the local DeskDive HUD.";

const PAUSED_NOTE =
  "[DeskDive note: The session was paused by local mouse or keyboard input. MCP cannot resume it; ask the user to click Resume in the DeskDive HUD before retrying.]";

const isDeskDive = (server: string) => server.toLowerCase() === "deskdive";

/** Appends single-monitor capture and HUD-only resume guidance to DeskDive tool descriptions. */
export function decorateDeskDiveDescription(info: Pick<McpToolInfo, "server" | "tool" | "description">): string {
  const base = info.description || `${info.tool} (MCP server ${info.server})`;
  if (!isDeskDive(info.server)) return base;
  if (info.tool === "desktop_observe" && !base.includes("monitor_id")) {
    return `${base} ${OBSERVE_HINT}`;
  }
  if (info.tool === "session_resume" && !base.includes("physical_takeover")) {
    return `${base} ${RESUME_HINT}`;
  }
  return base;
}

/** Appends a HUD-resume note when DeskDive reports a session paused by local input. */
export function annotateDeskDiveOutput(info: Pick<McpToolInfo, "server" | "tool">, text: string): string {
  if (!isDeskDive(info.server) || text.includes(PAUSED_NOTE)) return text;
  const physicalPause = /physical_takeover/i.test(text);
  const resumePaused = info.tool === "session_resume" && /\bpaused\b/i.test(text);
  if (!physicalPause && !resumePaused) return text;
  return `${text}${text ? "\n" : ""}${PAUSED_NOTE}`;
}
