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

- **Release 0.9.0 is published** (2026-12-26), tag `v0.9.0`, release id 498768941,
  marked Latest, 9 assets, all digests verified. Windows x64 installer is Azure
  Authenticode signed; macOS arm64 is signed, notarized, stapled; Linux ships an
  AppImage (with detached signature) and a `.deb`. Page:
  https://github.com/scottconverse/rigwell/releases/tag/v0.9.0
- `C:\release` holds the nine 0.9.0 assets plus update feeds, blockmap and
  earlier build artifacts. It is the local release staging area.
- **Branch `main`, HEAD `e1cfc30`** "Map ACP reasoning options and discover ACP
  models", pushed and in sync with origin. Working tree clean.
- CI for `e1cfc30`: `ci`, `website`, and `platforms` all completed successfully
  (checked 2027-01-01).
- Last four commits, newest first:
  - `e1cfc30` Map ACP reasoning options and discover ACP models
  - `97a901e` Make the Session Defaults fallback list selectable and ordered
  - `6aae84a` Keep sessions working when models change and select ACP models
  - `3b2f3c8` Add optional SearXNG provider to WebSearch
- Design history lives in `docs/decisions.md` (numbered entries, currently up
  to 578). Latest relevant: 576 (ACP model selection and key stripping), 577
  (Session Defaults fallback editor), 578 (ACP reasoning mapping, model-id
  suffix effort, ACP model discovery, `xhigh`).
- The next version number is not assigned. Owner-requested future items are
  tracked in `docs/next-version.md` (NV-001 hosted Stax, NV-002 Stax source
  assessment, NV-004 workstream write boundaries, already shipped; NV-003 was
  withdrawn).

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
Antigravity (`C:\Users\scott\Tools\agy\bin\agy.exe acp`) at xhigh, suffix, and
session effort; OpenCode (`C:\Users\scott\AppData\Local\Programs\ai.opencode.desktop\opencode-cli.exe acp`)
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
- Repo checkout: `C:\Users\scott\Desktop\Code\rigwell`.
- Owner's live config: `C:\Users\scott\.rigwell\settings.json`. 17 custom
  profiles: 13 generic-chat-completion-api local models, Claude Code
  (`claude-cli`), Codex (`codex-cli`), and two ACP profiles (Antigravity
  `gemini-4-neon-high`, OpenCode Gemini `google-ai-plan/gemini-helium` with
  `reasoningEffort: low`). Fallback pool of 8 profiles; session defaults use
  Claude Code at high reasoning, medium autonomy. **Never print or commit the
  file's API keys.** Probes redact them.
- GitHub auth for pushes: plain `git push` fails (no interactive prompt). Use
  the PAT helper: from the repo directory run
  `powershell.exe -NoProfile -NonInteractive -File C:\Users\scott\.codex\github-pat.ps1 git push origin main`
  (the helper only accepts `ls-remote`, `clone`, `fetch`, `pull`, `push` as the
  first git argument, so no `git -C`). For `gh` API calls the same helper works
  with `gh <args>`; keep `--jq` filters small, the raw API output is huge.
- Local SearXNG test build at `C:\Users\scott\Desktop\Code\searxng-local`
  (127.0.0.1:8888, start with `start-searxng.ps1`). Not a deployment.
- Temp probe scripts from the last session live in `%TEMP%` (`rigwell-acp-probe2`,
  `rigwell-discover-probe.ts`, `rigwell-acp-shot.ts` and friends). Bun scripts
  outside the repo must import repo files with absolute
  `file:///C:/Users/scott/Desktop/Code/rigwell/...` URLs.
- Do not touch the owner's real browser; headless test Chromium only.

## 6. Known open work

1. Two e2e deadlines are tight and occasionally flake under load:
   `test/e2e/guards.test.ts` (20 s) and the "two sessions" case in
   `test/e2e/worktree.test.ts` (5 s).
2. `test/parallel.test.ts:287` failed once in CI and passed on rerun.
   Investigate only if it recurs.
3. A blank-renderer anomaly seen once remains unexplained.
4. Archiving a Workstream keeps its integration worktree and branch. Documented
   behavior, not a leak; cleanup is a possible follow-up.
5. `test/cleanup.ts` orphan cleanup may be broader than needed.
6. **OpenCode vs Rigwell comparison is STOPPED at the owner's request** (never
   ran any trials). Saved state, hashes, and restart steps are in
   `C:\rigwell-eval-private\RESTART.md`. No proxy or driver process is alive.
   Restart only with owner authorization; the restart blocker note about shared
   Ollama traffic may be stale and must be rechecked. Neither engine reports
   per-subagent request counts; any report must say so.
7. DeskDive pin is unchanged at `v0.2.0-rigwell.2`. Upstream v0.5.2 was tested
   and recommended (unsigned; we would sign it ourselves); the pin change waits
   on the owner. Do not push or comment on `lymvista/DeskDive`; work on
   `scottconverse/DeskDive` only. Full rationale in HANDOFF.md.
8. Optional polish noted but not required: the `docs/auth.md` wording says ACP
   model ids "end in" the effort suffix, while the regex also accepts `_`, `:`,
   and string-start forms.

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
  `azure-signing` skill (`C:\Users\scott\.agents\skills\azure-signing\SKILL.md`,
  short form `python3 C:\Users\scott\.agents\skills\azure-signing\sign.py "<file.exe>"`;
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
- Subagent model choice (owner rule): use Factory's `deepseek-v4.1-flash-1017`
  first; fall back to Scott's Ollama copy `custom:ollama-ds41-flash-1017` only
  when Factory usage runs out. Do not switch the orchestrator model.
- Context discipline (owner rule): keep tool results small (about 1,500 tokens
  or fewer), read files with offset/limit, search with head limits, batch
  independent checks, never dump raw logs or whole doc trees.

## 8. Useful commands

```powershell
# From C:\Users\scott\Desktop\Code\rigwell
bunx tsc --noEmit -p .                 # root typecheck
bun test test/adapters/acp-client.test.ts   # one test file
bun test                               # full suite (Windows: run UI files singly)
bun src/cli/main.ts --help             # CLI smoke
bun run site:build                     # website
cd desktop; npm ci; npx tsc -p .       # desktop deps and typecheck

# Push (from the repo directory)
powershell.exe -NoProfile -NonInteractive -File C:\Users\scott\.codex\github-pat.ps1 git push origin main

# Exec smoke against a temp settings file
bun src/cli/main.ts exec --settings <file> -m <model-id> --cwd <dir> "Reply with exactly: OK"
```

## 9. First hour on a fresh clone

1. `git clone https://github.com/scottconverse/rigwell.git; cd rigwell; bun install; cd desktop; npm ci; cd ..`
2. Confirm `git log --oneline -3` shows `e1cfc30` at the top and the tree is clean.
3. `bunx tsc --noEmit -p .`
4. Read `docs/handoff/agent-brief.md`, then this file's sections 6 and 7.
5. Run one focused test file (for example `bun test test/adapters/acp-client.test.ts`)
   to confirm the toolchain works before touching anything.
