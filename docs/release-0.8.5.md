# Rigwell 0.8.5

**Release date:** 2026-12-15

Rigwell **0.8.5** adds persistent agent memory across projects, workstreams and missions, with guided audit and repair, semantic and hybrid search, sharing, sync, CLI and desktop access.

## Highlights

- **Project, workstream and mission memory (`src/memory/`):**
  - Notes live under the Rigwell home directory for each project, workstream and mission. Project identity is shared across git worktrees.
  - A bounded index is ranked by relevance to the current request and injected as reference data with staleness warnings.
  - Seven tools: `MemoryList`, `MemoryRead`, `MemorySearch`, `MemoryAudit`, `MemoryWrite`, `MemoryEdit`, and `MemoryDelete`. Read-only and spec sessions get the four read tools only.
  - Agent memory is on by default for trusted projects. Turn it off with `features.agent_memory: false` or `memory.enabled: false`.
  - Automatic turn capture is opt-in with `memory.autoCapture: true` and stays off by default. Captured notes are tentative and low confidence.
- **Guided audit and repair:**
  - `MemoryAudit` reports changed or missing sources, stale status, duplicate titles, oversized notes, empty notes, and notes without sources.
  - `MemoryEdit` can repair metadata without rewriting the body and requires `expectedSha256` for hash-safe repairs.
- **Search, trash and sharing:**
  - `MemorySearch` supports `lexical`, local `semantic`, and `hybrid` modes.
  - Deleted notes move to a trash area with metadata and can be restored.
  - Redacted JSON bundles can be exported and imported for sharing notes between stores.
- **Clients and interfaces:**
  - `rigwell memory` CLI commands: `list`, `search`, `read`, `write`, `edit`, `delete`, `trash`, `restore`, `audit`, `repair`, `export`, `import`, `scopes`.
  - Desktop Memory page with scope selection, search modes, note reading, audit results, trash restore, and delete confirmation.
  - Daemon memory RPC methods and ACP extension methods expose the same operations.
- **Sync and fixes:**
  - Sync supports project, workstream, and mission memory with safe relative paths and project restore with `--cwd`.
  - Automation memory sync now uses the `memory/` directory instead of `memory.md` and skips internal automation state files.
  - Child subagents share parent memory inside the same repository and get their own project memory across repositories.
  - Daemon-hosted `--settings` paths now work for TUI sessions and resumed sessions.
  - Fixed the stale settings comment about project configuration trust.

## Known limits

- Semantic memory search uses a local hashing embedder; it does not call an external embedding model.
- Memory is reference data and can be stale. Read a note and verify its sources before relying on it.
- Sharing uses exported bundles or the existing sync targets; there is no hosted memory service.
- The known limits in the 0.8.4 release notes still apply.

## Verification

- Root type check (`bunx tsc --noEmit -p .`) and desktop type check (`npx tsc --noEmit -p tsconfig.json`): 0 errors.
- Memory, sync, features, workstreams, missions, protocol, compaction, Script, and config suites passed after rebasing onto the 0.8.4 line.
- A second isolated pilot pair verified stale-note audit and hash-safe repair.
- Main CI (`ci`, `platforms`) green on the release commit.
- The release folder passed `check-release.ts` before upload.
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`), and `SHA256SUMS.txt`.
