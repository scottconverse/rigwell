# Handoff: Rigwell current state

Updated 2026-12-26. Start here. The previous long handoff is preserved as
[HANDOFF-history.md](HANDOFF-history.md) and is historical, not current.

## Current release

- **0.9.0**, tag `v0.9.0` at the release commit, published 2026-12-26.
- Release page: https://github.com/scottconverse/rigwell/releases/tag/v0.9.0
- Public and latest, with nine assets for Windows, macOS, and Linux.
  Windows x64 is Azure Authenticode signed. macOS arm64 is signed, notarized,
  and stapled. Linux ships an AppImage with a detached signature and a `.deb`.
- `main` and the release tag point at the same commit. Earlier CI and
  documentation commits remain in history.
- The release is verified: version consistency, release feed checks, downloaded
  asset hashes, silent Windows upgrade, macOS notarization, and the live site.

## What Rigwell is

A local coding workbench: CLI, TUI, desktop app, SDK, direct and native-client
providers, tools and permissions, persistent Workstreams, Missions, memory,
MCP connectors, automations, machines, and evaluation. License: AGPL-3.0-only.

## Fresh machine setup

Use Bun 1.4.4, Node 22, Git, and ripgrep.

```sh
git clone https://github.com/scottconverse/rigwell.git
cd rigwell
bun install
cd desktop
npm ci
cd ..
bunx tsc --noEmit -p .
bun test
cd desktop
npx tsc -p .
```

Build the website with `bun run site:build`. Desktop packaging and the bundled
DeskDive fetch are documented in [desktop development](../desktop.md) and
[desktop control](../desktop-control.md).

## Repository map

- `src/`: daemon, sessions, providers, tools, permissions, storage, MCP,
  Workstreams, Missions, memory, automations, machines, eval.
- `desktop/`: Electron main, preload, and React renderer.
- `test/`: unit, integration, desktop, and end-to-end tests. Tests use fake
  providers and temporary profiles.
- `docs/`: user manual, release notes, decisions, connectors, desktop control,
  Workstreams, and install and release instructions.
- `website/`: landing page and generated documentation.
- `spec/`: harness and prompt specification.
- `scripts/`: release, fetch, signing, and verification helpers.

The detailed code map and working rules remain in [agent-brief.md](agent-brief.md).

## State

- 0.9.0 full root suite in CI: **1,818 passed, 121 skipped, 0 failed** across
  1,939 tests in 288 files. The Linux test job skips Windows-only tests; the
  separate `desktop` job passed. Typecheck passed locally.
- Approved specs now end with a convergence report. A spec handoff or an
  in-place approval adds the `Converge` tool; the report is saved beside the
  spec, persists in session settings, and returns the agent to work when gaps
  remain. The desktop test helper also bounds Electron shutdown, and three
  real-Git tests now have 30-second deadlines.
- Workstreams now support approved integration branches, exact member command
  allowlists, scoped full-shell starts, and validators that run in the member
  worktree. `SyncAgent` refuses a busy member, matching `MergeAgent`.
- DeskDive is bundled at `v0.2.0-rigwell.2`, pinned by SHA-256 in
  `scripts/fetch-deskdive.ts` and documented in
  [desktop control](../desktop-control.md). It provides the desktop MCP tools;
  Rigwell keeps its own planning, model choice, and permission gates.
- Memory, Missions, ACP, MCP connectors, automations, machines, and the desktop
  app remain as documented in the release notes and user manual.

## Open work

1. Two end-to-end deadlines are tight and occasionally flake under load:
   `test/e2e/guards.test.ts` (20 s) and the "two sessions" case in
   `test/e2e/worktree.test.ts` (5 s).
2. `test/parallel.test.ts:287` failed once in CI and passed on rerun.
   Investigate only if it recurs.
3. The blank-renderer anomaly seen once remains unexplained.
4. Archiving a Workstream keeps its integration worktree and branch. This is
   documented behavior, not a leak, but cleanup remains a possible follow-up.
5. `test/cleanup.ts` orphan cleanup may be broader than needed.

## DeskDive status

- Pin: `v0.2.0-rigwell.2` from `scottconverse/DeskDive`, with three platform
  SHA-256 values in `scripts/fetch-deskdive.ts`.
- Upstream `lymvista/DeskDive` is at v0.3.0. PRs #37, #38, #40, #42, and #71
  remain open and unmerged. The maintainer paused `main` for v0.4.0
  cross-platform verification and said no rebase is needed now.
- Do not push or comment on `lymvista/DeskDive`. Work on
  `scottconverse/DeskDive` is allowed. Do not merge upstream PRs.
- Evaluate moving the pin only after the five PRs land. Do not swap engines.

## OpenSky decision

OpenSky is a strong standalone voice-first desktop agent, but it is not a
replacement for DeskDive inside Rigwell. It has no MCP server, its headless CLI
cannot approve batches on Windows or type and press keys there, and it brings
its own planner, providers, and screenshot path. Those would bypass Rigwell's
permission boundary and duplicate its model routing.

Keep DeskDive. Borrow ideas only: a deterministic local fast path for safe
commands, live voice with spoken approvals on top of the existing dictation,
and numbered on-screen controls with local review.

## Release and signing

Read [release updates](../release-updates.md), [install](../install.md), and
[desktop development](../desktop.md) before cutting a release.

- Run the affected tests, the full suite once, both typechecks, and the site
  build. Keep the version in `package.json`, `desktop/package.json`,
  `desktop/package-lock.json`, `docs/acp-registry.json`, and the versioned
  documentation in sync.
- Windows uses the established Azure sign-only workflow. Verify the final
  installer and every bundled program file before publication.
- macOS uses the signing workflow in `scottconverse-apps/rigwell-macos-signing`.
  Done means the expected Mach-O count, `Accepted`, and
  `source=Notarized Developer ID`.
- Linux regenerates the update feeds and signs the AppImage with the existing
  update signing credential.
- Published tags and release assets are immutable. Never force push or replace
  a published asset.

## Working rules

- Commit and push `main` as part of the work. Open a pull request only when the
  owner asks for one.
- Preserve unrelated working-tree changes. Do not rewrite published history.
- Never commit credentials, private transcripts, private repository files, or
  actual model identifiers. Tests must use fake providers.
- Do not use the U+2014 character in files, prose, or commits.
- Report source, test, installed, and published results separately. Do not
  describe a prepared or running check as complete.
