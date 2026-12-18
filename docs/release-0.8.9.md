# Rigwell 0.8.9

**Release date:** 2026-12-17

Rigwell **0.8.9** adds approved integration branches and shell access for Workstream members, and makes member sync wait until the member is idle.

## Highlights

- **Workstream integration branches (`src/workstreams/integration.ts`, `src/workstreams/index.ts`):**
  - A proposal can include an `integration` object with a branch, up to 20 exact validators and `autoMerge`. Approval creates a persistent integration worktree at the lead repository's current commit and starts scoped members from that branch.
  - The branch is validated before use: it rejects `..`, `@{}`, backslashes, `.lock`, a leading dot or slash, and a trailing slash or dot, and it cannot be the lead's checked-out branch.
  - `SyncAgent` merges the integration branch into one member worktree, with an optional checkpoint commit for a dirty tree and an automatic abort and conflict report.
  - `MergeAgent` requires an approved auto-merge, a clean and synced member, a clean integration worktree, an idle member, passing validators and `approve: true`. It merges with `--no-ff` into the integration branch and never pushes.
  - `SyncAgent` now refuses a member that is not idle, matching `MergeAgent`. The member worktree is not touched while a turn is running.
- **Approved member commands (`src/workstreams/shell-scope.ts`, `src/workstreams/write-scope.ts`):**
  - Each member entry can list up to 30 exact `commands` for its `RunCommand` tool. Approved commands run without a second prompt after the block and interactive-approval checks reject unsafe entries.
  - `shell: true` adds the full `Execute` tool behind the normal permission gate.
  - Both tools must start with a `cwd` inside the member worktree. The optional sandbox remains the boundary for whatever a command does after it starts.
- **Docs and tests:**
  - The Workstreams reference and user manual now describe integration branches, validator scope, approved commands, full-shell cwd limits and the retained integration worktree on archive.
  - The approval panel labels validators as running in the member worktree.
  - An end-to-end test covers the busy-member sync refusal.

## Known limits

- Validators run in the member's worktree, not in the integration worktree, and are not run again after the merge.
- `MergeAgent` and `SyncAgent` never push. Publishing the integration branch remains a separate, confirmed action.
- Archiving a Workstream keeps its integration worktree and branch.
- Without the optional sandbox, full shell is confined only by its starting `cwd`; a command that changes directory can reach the rest of the machine.
- The bundled DeskDive core is unchanged at `v0.2.0-rigwell.2`. The limits in the [0.8.8 release notes](release-0.8.8.md) still apply.

## Verification

- `bun run typecheck` passed.
- `bun test test/permissions test/workstreams` passed with 110 tests.
- Full root suite: 1,884 passed, 26 skipped, 0 failed across 1,910 tests.
- Signed installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`).
