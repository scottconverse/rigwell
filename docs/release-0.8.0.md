# Rigwell 0.8.0

**Release date:** 2026-12-07

Rigwell **0.8.0** adds clean-room **ACP Client** support and a **SHA-256 verified ACP Registry installer**, allowing Rigwell sessions, Workstreams, and Missions to spawn any local Agent Client Protocol (ACP v1) coding agent over stdio alongside direct Ollama/`llama.cpp` and cloud API models.

## Highlights

- **Clean-Room ACP Client Adapter (`src/adapters/acp-client.ts`, Decision 558):**
  - Implements `ModelAdapter` over stdio JSON-RPC 2.0 (`initialize` → `session/new` → `session/prompt` → streaming `session/update` → `session/cancel`).
  - Configured in `customModels[]` with `"executionBackend": "acp"` and an explicit `"command": string[]` argv array (spawned with `shell: false`, zero shell expansion).
  - Streams `agent_message_chunk`, `agent_thought_chunk`, and `tool_call` / `tool_call_update` metrics directly into Rigwell's session loop.
  - Bridges ACP `session/request_permission` requests into Rigwell's permission approval flow and fails closed when no permission handler is attached (preserving Decision 330).
  - Supports clean `AbortSignal` cancellation (`session/cancel` + deterministic child process teardown).
- **SHA-256 Verified ACP Registry Installer (`src/storage/acp-registry.ts`, `src/cli/acp-registry.ts`):**
  - New CLI commands: `rigwell acp-registry list`, `rigwell acp-registry install <id> [--add-model]`, and `rigwell acp-registry remove <id>`.
  - Resolves platform-specific artifacts (`win32-x64`, `darwin-arm64`, `linux-x64`, etc.), enforces **mandatory SHA-256 digest verification** before installation (refusing missing or mismatched digests), and installs into `~/.rigwell/tools/<agent-id>/<version>/`.
- **Desktop Custom Models Settings (`desktop/renderer/components/SettingsAgent.tsx`):**
  - Adds **Local ACP agent (stdio)** execution option and **ACP command** field directly in Settings → Custom Models.

## Verification

- `bun x tsc --noEmit` and `bun x tsc -p desktop/tsconfig.json --noEmit` — 0 errors.
- `test/adapters/acp-client.test.ts` — 5/5 passing, including a live stdio round-trip where `AcpClientAdapter` drives Rigwell's own `rigwell acp` server, permission bridging (allow, deny, fail-closed), tool metrics, and `AbortSignal` cancellation.
- `test/storage/acp-registry.test.ts` — 4/4 passing (manifest parsing, verified HTTP install + `customModels` generation + removal, mandatory SHA-256 mismatch rejection, missing digest rejection, and path-traversal rejection).
- `test/adapters/native-cli.test.ts`, `test/desktop/model-auth.test.ts`, and `test/e2e/acp-interop.test.ts` — 44/44 total passing (`260` assertions).
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`), and `SHA256SUMS.txt`.
