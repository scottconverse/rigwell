# Cold-start handoff: Rigwell

Written 2027-01-01 for an agent picking up this project with no prior context.
Read this first, then [agent-brief.md](agent-brief.md) (working rules and code
map) and [HANDOFF.md](HANDOFF.md) (rolling state, DeskDive/OpenSky/Freefall
decisions, release and signing procedure). [HANDOFF-history.md](HANDOFF-history.md)
is historical; [PARITY.md](PARITY.md) is implementation and acceptance history,
not permission to restart work.

## 1. What this is

Rigwell is a local workbench for coding agents: CLI, TUI, Electron desktop app,
SDK, direct provider APIs, signed-in official coding clients (Claude Code,
Codex), ACP agents, tools and permissions, persistent Workstreams, staged
Missions, memory, MCP connectors, automations, machines, and evaluation.
Repository: https://github.com/scottconverse/rigwell. License: AGPL-3.0-only.
Built from `spec/harness-spec.md` and `spec/prompts.md`. The owner is Scott
Converse (GitHub `scottconverse`); he is the only authority for releases,
pushes beyond `main`, real-model acceptance runs, and desktop takeover.

## 2. Where things stand right now

- **Release 0.9.1 is published** (2027-01-01), tag `v0.9.1`, tag commit
  `fab732816070bace62b71cf87548104ad96703a0`, release id `507269440`, marked
  Latest, 9 assets, all digests verified. Windows x64 installer is Azure
  Authenticode signed (installer + all 20 bundled binaries including DeskDive
  `v0.5.2`); macOS arm64 is Developer ID signed, Apple notarized (`"Accepted"`),
  and stapled (`source=Notarized Developer ID`, Mach-O count `14`, run
  `53252414113`); Linux ships an Ed25519-signed AppImage with detached
  signature, `latest-linux.yml`, and a `.deb`. Page:
  https://github.com/scottconverse/rigwell/releases/tag/v0.9.1
- Previous release **0.9.0** (`v0.9.0`, published 2026-12-26, release id
  `498768941`) remains available at
  https://github.com/scottconverse/rigwell/releases/tag/v0.9.0; its local
  staging folder is preserved untouched alongside the `0.9.1` release folder.
- **Branch `main`:** clean and pushed at `v0.9.1` (`fab7328`) plus this
  post-release docs update.
- CI for `fab7328`: `ci` (`53251018694`), `website` (`53251018691`), and
  `platforms` (`53251018675`, macOS-15 and Windows-2022) all completed
  **success**. Both independent pre-release audits passed (`Audit 1` fresh
  zero-context `outside-auditor` and `Audit 2` external DeepSeek V4.1 Flash
  1214 via OpenCode).
- Design history lives in `docs/decisions.md` (numbered entries up to 584).
  Owner-requested future items are tracked in `docs/next-version.md` (NV-001,
  NV-002 dropped 2027-01-01; NV-003 withdrawn; NV-004 already shipped).

## 3. The most recent work in detail (commit `e1cfc30`)

The owner asked to "fix the gaps" around reasoning effort for ACP agents after
finding that ACP profiles ignored `reasoningEffort` and that model discovery
was missing. Shipped and verified:

1. **Reasoning reaches ACP agents.** After model selection, the ACP client
   (`src/adapters/acp-client.ts`) looks for a `configOptions` entry with id
   `thought_level`, `effort`, `reasoning_effort`, `reasoning` or
   `reasoningeffort`. It maps the request's reasoning effort onto the offered
   values: exact match when offered, else nearest by rank (ties pick the
   higher), `off`/`none` to the lowest offered level, `dynamic` left alone.
   It calls `session/set_config_option` and fails loudly if the agent errors or
   keeps a different value. When `session/set_model` returns no config state
   (Antigravity returns `{}`), the effort option is sent even when `session/new`
   already reported the same value.
2. **Model-id suffix derivation.** `src/storage/models.ts` `effortFromAcpModelId`
   derives a profile `reasoningEffort` from a trailing `minimal|low|medium|high|
   xhigh|max` suffix (after `-`, `_`, `:` or string start) on ACP profiles. An
   explicit profile effort wins; live session effort overrides at request time.
3. **ACP model discovery.** `discoverAcpModels` in `src/adapters/acp-client.ts`
   starts an agent, reads `models.availableModels` (or the `model` config
   option choices) plus every `configOptions` entry, and closes it. The new
   `model_setup_acp_models` RPC (`src/model-setup/rpc.ts`) validates argv and
   backs the **Discover models** button in the desktop custom model editor
   (`desktop/renderer/components/SettingsAgent.tsx`, helpers in
   `desktop/renderer/lib/custom-models.ts`).
4. **`xhigh`** is now in the Composer (`desktop/renderer/components/Composer.tsx`),
   Session Defaults, and the TUI cycle (`src/tui/reducer.ts`).

Tests added in `test/adapters/acp-client.test.ts`,
`test/storage/acp-registry.test.ts`, `test/model-setup/rpc.test.ts`,
`test/desktop/model-setup-ui.test.ts`, `test/tui/reducer.test.ts`. Docs updated:
`docs/auth.md` (Signed-in agents over ACP section), `docs/decisions.md` 578,
`docs/handoff/HANDOFF.md`.

Live verification against real agents (all `exit=0`, reply OK):
Antigravity (`agy acp`) at xhigh, suffix, and
session effort; OpenCode (`opencode-cli acp`)
at low, xhigh, off. Live discovery: Antigravity exposes 23 models with
`thought_level` (`low|medium|high|xhigh`); OpenCode exposes 74 models with
`effort` (`minimal|low|medium|high|xhigh|default`).

## 4. Test and validation state

- Root typecheck `bunx tsc --noEmit -p .` passed on `e1cfc30`. Desktop typecheck
  is `cd desktop; npx tsc -p .`.
- Full root suite on this Windows box at `e1cfc30`: **1,923 pass, 27 skip,
  13 fail** in 1,129 s (log was `%TEMP%\rigwell-full-test.log`). None of the 13
  failures touched changed code. All were environment flakes: loopback
  `ETIMEDOUT`/`ECONNREFUSED` and headless Chromium sandbox/network-service
  crashes.
  - Nine failing files passed when rerun individually: `native-cli`,
    `code-providers`, `oauth`, `e2e/exec`, `e2e/protocol`, `phone-ui`,
    `remote-view-ui`, `shared-session-ui`, `workstreams-ui`.
  - Two still failed standalone on environment errors: `test/desktop/agent-browser.test.ts`
    (Chromium sandbox cannot access executable; network service crashed) and
    `test/desktop/electron.test.ts` (Electron launch ECONNREFUSED on the
    inspector port). Treat both as environment, not regressions.
- Known suite behavior on Windows: **run headless Chromium UI test files one at
  a time**. Two in one `bun test` invocation or concurrently cause
  `ERR_CONNECTION_TIMED_OUT` / goto timeouts. CI runs the full suite on Linux
  under Xvfb (`.github/workflows/ci.yml`), so CI green is the real gate.
- Per the owner's standing test rule: after a fix, run only that fix's tests;
  run the full suite once at the end. Long jobs go to a log file in the
  background; read only summaries and failures.

## 5. Environment and tooling

- Windows 11 box, PowerShell 7. Bun 1.4.4, Node 22, Git, ripgrep.
- Repo checkout: `<repo>` (for example, `rigwell/`).
- Owner's live config: `~/.rigwell/settings.json`. Contains custom profiles
  across local OpenAI-compatible models, signed-in CLI backends (`claude-cli`,
  `codex-cli`), and two ACP profiles. **Never print or commit the
  file's API keys or actual model identifiers.** Probes redact them.
- GitHub auth for pushes: plain `git push` fails (no interactive prompt). Use
  the owner's PAT helper: from the repo directory run
  `powershell.exe -NoProfile -NonInteractive -File <pat-helper.ps1> git push origin main`
  (the helper only accepts `ls-remote`, `clone`, `fetch`, `pull`, `push` as the
  first git argument, so no `git -C`). For `gh` API calls the same helper works
  with `gh <args>`; keep `--jq` filters small, the raw API output is huge.
- Local SearXNG test build at `<local-searxng>`
  (127.0.0.1:8888, start with `start-searxng.ps1`). Not a deployment.
- Temp probe scripts from the last session live in `%TEMP%` (`rigwell-acp-probe2`,
  `rigwell-discover-probe.ts`, `rigwell-acp-shot.ts` and friends). Bun scripts
  outside the repo must import repo files with absolute `file://` URLs.
- Do not touch the owner's real browser; headless test Chromium only.

## 6. Known open work

1. `test/parallel.test.ts:287` failed once in CI and passed on rerun.
   Investigate only if it recurs.
2. A blank-renderer anomaly seen once remains unexplained.
3. Desktop control and voice UX follow-up ideas are deferred until requested.
4. **Closed/dropped on 2027-01-01:** tight e2e deadlines fixed (decision 582),
   `test/cleanup.ts` orphan cleanup tightened (decision 581), Workstream
   archive integration worktree opt-in cleanup added (decision 580),
   `docs/auth.md` suffix phrasing updated, DeskDive upgraded to upstream
   `lymvista/DeskDive` `v0.5.2` (decision 579), OpenCode vs. Rigwell eval
   dropped (the private local eval directory was left untouched on disk), and NV-001 /
   NV-002 dropped.

## 7. Working rules (non-negotiable)

- Commit and push `main` as part of the work. Open a pull request only when the
  owner asks. Never rewrite published history; tags and release assets are
  immutable.
- Preserve unrelated working-tree changes; never reset a worktree to "start
  fresh".
- Never commit credentials, private transcripts, private repo files, or actual
  model identifiers from the owner's setup. Tests use fake providers and
  temporary `RIGWELL_HOME`s.
- Do not use the U+2014 (em dash) character in files, prose, or commits.
- Report source, test, installed, and published results separately. Never
  describe a prepared or running check as complete.
- Real-model, desktop-takeover, and delegation acceptance runs need owner
  authorization. Bedrock has no owner-account live test.
- Windows releases: every shipped `.exe`/installer gets signed via the
  `azure-signing` skill (`<azure-signing>/SKILL.md`,
  short form `python3 <azure-signing>/sign.py "<file.exe>"`;
  exit 2 means run it again; ship only the signed file) before checksums,
  upload, or hand-over. macOS signing uses the workflow in
  `scottconverse-apps/rigwell-macos-signing`; done means expected Mach-O count,
  `Accepted`, and `source=Notarized Developer ID`. Linux regenerates update
  feeds and signs the AppImage with the existing update signing credential.
- Release cuts: read `docs/release-updates.md`, `docs/install.md`, and
  `docs/desktop.md` first. Keep versions in sync across `package.json`,
  `desktop/package.json`, `desktop/package-lock.json`, `docs/acp-registry.json`,
  and versioned docs. Run affected tests, the full suite once, both typechecks,
  and the site build.
- Subagent model choice (owner rule): use the owner's configured fast worker
  model first; fall back to the configured local backup only when primary usage
  runs out. Do not switch the orchestrator model.
- Context discipline (owner rule): keep tool results small (about 1,500 tokens
  or fewer), read files with offset/limit, search with head limits, batch
  independent checks, never dump raw logs or whole doc trees.

## 8. Useful commands

```powershell
# From <repo>
bunx tsc --noEmit -p .                 # root typecheck
bun test test/adapters/acp-client.test.ts   # one test file
bun test                               # full suite (Windows: run UI files singly)
bun src/cli/main.ts --help             # CLI smoke
bun run site:build                     # website
cd desktop; npm ci; npx tsc -p .       # desktop deps and typecheck

# Push (from the repo directory)
powershell.exe -NoProfile -NonInteractive -File <pat-helper.ps1> git push origin main

# Exec smoke against a temp settings file
bun src/cli/main.ts exec --settings <file> -m <model-id> --cwd <dir> "Reply with exactly: OK"
```

## 9. First hour on a fresh clone

1. `git clone https://github.com/scottconverse/rigwell.git; cd rigwell; bun install; cd desktop; npm ci; cd ..`
2. Confirm `git status` is clean and `git log --oneline -5` shows the latest `0.9.1` commits at the top.
3. `bunx tsc --noEmit -p .`
4. Read `docs/handoff/agent-brief.md`, then this file's sections 6 and 7.
5. Run one focused test file (for example `bun test test/adapters/acp-client.test.ts`)
   to confirm the toolchain works before touching anything.
