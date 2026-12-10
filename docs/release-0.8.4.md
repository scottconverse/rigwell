# Rigwell 0.8.4

**Release date:** 2026-12-10

Rigwell **0.8.4** stops false stalls on local model servers, gives long sessions more room between compactions, and adds everyday chat tools: copy, find, message history, edit, rewind, fork, right-click menus, and built-in offline dictation.

## Highlights

- **Local servers: no more false stalls (`src/adapters/sse.ts`, `src/agent/guards.ts`):**
  - A llama.cpp server with few slots makes later requests wait in line, with no data at all until a slot is free. Rigwell treated that silence as a stalled stream, cut the request after 120 s, and moved to fallback models.
  - For servers on this computer or the local network (loopback, private and link-local addresses, `*.local`, Tailscale), Rigwell now waits up to `llmQueueWaitTimeout` (default 15 minutes) for the server to start the request. The `llmRequestTimeout` limit counts from the first reply, not from the send.
  - When the server is llama-server, the chat shows **Reading prompt N%** while the server reads a long prompt.
  - Cloud endpoints keep the old behavior. `llmQueueWaitEndpoints: "all-custom"` turns the new rule on for every custom endpoint.
- **More room between compactions (`src/agent/session.ts`):** after a compaction the kept context is at most half the compaction point, so a 65,536-token window gets about 25,000 tokens of work per cycle instead of about 9,500. Large windows keep the 40,000-token ceiling. The daemon log shows the window, the compaction point and the runway once per session.
- **Failed turns keep their error (`src/storage/transcript.ts`):** a failed turn saves the error name, message, kind, model and elapsed time with its outcome, and writes one line to the daemon log.
- **Chat tools (desktop):**
  - Copy buttons on code blocks and replies; every Copy uses the system clipboard and reports a failure.
  - **Find in chat** (`Ctrl+F`) and a **Jump to latest** button.
  - **Up arrow** recalls earlier messages in the message box.
  - **Edit** a sent message, **Rewind** the chat to before a message, or **Fork** a new session from it.
  - **Edit**, **Delete** and **Steer now** for messages that wait in the queue.
  - Right-click menus for sidebar sessions (**Rename**, **Pin**, **Archive**, **Delete**) and for text. **Delete** removes the session and its search index entries.
- **Whistle offline dictation:** Settings > Voice dictation > **Whistle (built in, offline)**. The first use downloads the engine and its model (about 18 MB) once.

## Known limits

- The known limits in the 0.8.3 release notes still apply.

## Verification

- `bun run typecheck` and the desktop type check: 0 errors. Main CI (`ci`, `platforms`) green on the release commit.
- Queue wait checked against a real llama-server (build 13004, one slot): with a 10 s idle limit, a request that waited 41 s for the slot still finished, and both requests showed prompt progress.
- New tests: `test/adapters/stall-timers.test.ts`, `test/agent/long-session-parity.test.ts`, `test/storage/transcript.test.ts`, and the desktop Electron tests for the chat tools.
- The release folder passed `check-release.ts` before upload.
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`), and `SHA256SUMS.txt`.
