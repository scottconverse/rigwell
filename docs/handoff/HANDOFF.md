# Handoff: Rigwell current state

Updated 2026-12-28. Start here. The previous long handoff is preserved as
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
- MCP tool results now pass image blocks to models that accept images, capped at
  5 MiB and checked by their first bytes; models that cannot look at images get
  a one-line note naming how many were omitted. The Chat Completions adapter
  still sends tool results as text only.
- `WebSearch` accepts an optional `searxng` provider. Set `webSearch.provider`
  to `"searxng"` and `webSearch.baseUrl` (or `SEARXNG_BASE_URL`) to query a
  SearXNG instance with JSON output; `webSearch.apiKey` is optional and sent as
  a Bearer token. DuckDuckGo remains the default, and keyed providers still take
  auto-selection priority. A local Windows test build using the co-op Seznam
  and MWMBL config lives outside the repo at
  `C:\Users\scott\Desktop\Code\searxng-local` (127.0.0.1:8888, start with
  `start-searxng.ps1`). It is a local test build, not a deployment.
- Sessions keep working when configured models change or disappear. Model
  ids resolve against current settings on every use; a removed session or
  default model falls back to the configured fallback pool (or the first
  working profile) with a note, auto routing skips removed candidates,
  `load_session` heals a removed saved model, and the desktop picker refreshes
  on open and marks unavailable models with their reason. The Session Defaults
  fallback editor now selects models from the available list, reorders or
  removes entries, and validates on save instead of using a raw ID textarea.
  ACP profiles now select their configured model through `session/set_model` or
  `session/set_config_option` when the agent ignores `session/new`, map
  reasoning effort onto `thought_level` or `effort` config options, derive a
  profile effort from model id suffixes such as `-xhigh`, and run with
  inherited provider API keys removed. The custom model editor offers
  Discover models through `model_setup_acp_models`, and the desktop, TUI and
  Session Defaults reasoning controls include `xhigh`. Claude Code, Codex,
  Antigravity and OpenCode were each verified end to end as signed-in
  backends, with live ACP reasoning and discovery checks on Antigravity and
  OpenCode. See [auth](../auth.md#signed-in-agents-over-acp).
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
6. The OpenCode versus Rigwell comparison is paused with no trials run. The
   adapter is merged. Restart steps and file hashes are in
   `C:\rigwell-eval-private\RESTART.md`. Neither engine reports per-subagent
   request counts; a report must say so.
7. The DeskDive pin is unchanged at `v0.2.0-rigwell.2`. v0.5.2 is tested and
   recommended; the pin change waits on the owner.

## DeskDive status

- Pin: `v0.2.0-rigwell.2` from `scottconverse/DeskDive`, with three platform
  SHA-256 values in `scripts/fetch-deskdive.ts`. This is still the shipped pin.
- Upstream `lymvista/DeskDive` released v0.5.2 on 2026-12-26. Our PRs #37, #38,
  #40 and #42 are closed; the maintainer shipped equivalent changes in his own
  commits, with co-author credit on some. He also landed an active-monitor
  scoping change, but the v0.5.2 default MCP capture still covers the whole
  virtual desktop.
- v0.5.2 tested over MCP on this box: acts execute in 127 to 157 ms with no
  approval step, observe returns JPEG only, and real user input pauses the
  session until a human clicks Resume in the local HUD. The pause is the
  safety behavior (it also releases held keys), not an approval gate; MCP
  cannot resume it, and no setting disables it.
- v0.5.2 is unsigned. It carries the capture teardown fix and the DWM-cloaked
  false-positive fix. It ships Apache-2.0 with MIT notices for Freefall and
  OpenSky code.
- Recommendation: pin v0.5.2, sign its Windows binary ourselves, and handle
  monitor selection and the paused message in Rigwell. No fork is needed. The
  pin change is pending the owner's decision.
- Do not push or comment on `lymvista/DeskDive`. Work on
  `scottconverse/DeskDive` is allowed. Do not merge upstream PRs.

## OpenSky decision

OpenSky is a strong standalone voice-first desktop agent, but it is not a
replacement for DeskDive inside Rigwell. It has no MCP server, its headless CLI
cannot approve batches on Windows or type and press keys there, and it brings
its own planner, providers, and screenshot path. Those would bypass Rigwell's
permission boundary and duplicate its model routing.

Keep DeskDive. Borrow ideas only: a deterministic local fast path for safe
commands, live voice with spoken approvals on top of the existing dictation,
and numbered on-screen controls with local review.

## Freefall decision

Freefall is not a drop-in engine either. Its MCP server is a task API over its
own agent brain, the Windows preview hangs until issue #1510, and the current
build is macOS 14+ on Apple silicon only. Keep DeskDive and borrow Freefall's
safety UX: an effect taxonomy, a planner and decider split, and a password
blackout. A macOS-only spike is possible later; revisit Windows after #1510.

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
