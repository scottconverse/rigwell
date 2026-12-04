# Rigwell 0.6.0

Rigwell **0.6.0** brings all three desktop platforms to full release parity — **Windows x64**, **macOS arm64**, and **Linux x64** — and ships all Tier 1–3 agent, CLI, desktop, review, routing, and platform-reach capabilities.

## Downloads

- **Windows x64:** [rigwell-setup-0.6.0-x64.exe](https://github.com/scottconverse/rigwell/releases/download/v0.6.0/rigwell-setup-0.6.0-x64.exe) — signed, Smart-App-Control-clean NSIS installer
- **macOS arm64:** [Rigwell-0.6.0-arm64.pkg](https://github.com/scottconverse/rigwell/releases/download/v0.6.0/Rigwell-0.6.0-arm64.pkg) — signed, Apple-notarized, stapled installer package
- **Linux x64 (AppImage):** [rigwell-0.6.0-x86_64.AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.6.0/rigwell-0.6.0-x86_64.AppImage)
- **Linux x64 (Debian/Ubuntu):** [rigwell-0.6.0-amd64.deb](https://github.com/scottconverse/rigwell/releases/download/v0.6.0/rigwell-0.6.0-amd64.deb)
- [Release assets, checksums and signing receipts](https://github.com/scottconverse/rigwell/releases/tag/v0.6.0)
- [User manual](user-manual.md) and [installation guide](install.md)

## Tier 1: CLI, ACP & Agent Parity

### Headless CLI output/input modes & ACP
- Added `-o, --output-format <text|json|stream-json|stream-jsonrpc|acp>` and `--input-format <stream-json|stream-jsonrpc>` to `rigwell exec`.
- `--output-format json` emits a single structured JSON summary with final text, session ID, tool activity, and token usage.
- `--output-format stream-json` emits newline-delimited JSON events as turns progress, and pairs with `--input-format stream-json` for multi-turn stdin automation.
- `--output-format acp` exposes an Agent Client Protocol (ACP) stdio bridge for editors and orchestrators.

### Tool, prompt, file & worktree flags
- `--list-tools` prints available built-in and MCP tools and exits.
- `--only-tools`, `--add-tools`, and `--remove-tools` accept comma-separated tool IDs and MCP selectors (`MCP:<server>` or `MCP:<server>/<tool>`).
- `--append-system-prompt <text>` and `--append-system-prompt-file <path>` extend the session system prompt without editing global settings.
- `-f, --file <path>` reads the prompt from a file; `-w, --worktree [name]` launches the run in an isolated Git worktree; `--disable-builtin-skills` disables built-in skills for the session.

### Standalone CLIs: `doctor`, `mcp`, `loop`
- `rigwell doctor [--json] [--verbose] [--timeout <ms>] [--checks <list|all>]` diagnoses environment health (runtime, Git, ripgrep, credentials, models, daemon, MCP servers, and worktrees).
- `rigwell mcp list|add|remove|auth|permissions` manages MCP server definitions, authentication, and tool permissions directly from the terminal.
- `rigwell loop create|list|pause|resume|cancel` creates and manages recurring automation loops and continuous session goals from the CLI.

### `WebSearch`, `GenerateDroid` & Workstream Tasks
- **`WebSearch` tool:** Gives agents structured web search directly inside the tool loop with permission gating.
- **`GenerateDroid` tool:** Generates custom agent/droid definitions from natural-language specifications into project or user agent directories.
- **Workstream Tasks:** Structured task tracking inside Workstreams (create, assign, update status, dependencies, and completion criteria) usable by both local and remote SSH Workstream members.

## Tier 2: Desktop Tiling, Review, Goals & Auto-Model Router

### Multi-window & split-pane tiling
- Open multiple independent Rigwell desktop windows managed by the new Electron window manager, each with its own active session or page.
- Split-pane tiling (`SplitView`) lets you place sessions, files, terminal, or review side by side within a window with resizable panes.

### PR Auto-Fix, PR Layer Manifests & moved-code diff
- **PR Auto-Fix:** Coordinates Workstream agents to inspect failing CI checks and review comments on a pull request, prepare targeted fixes in an isolated worktree, and verify results before you confirm any push.
- **PR Layer Manifests:** Groups large diffs into logical review layers so reviewers can inspect architectural changes in order instead of one flat file list.
- **Moved-code diff:** Detects relocated code blocks across files and highlights only genuine edits inside moved code, reducing review noise during refactors.

### Continuous Session Goals & Automation Memory
- **Continuous Session Goals:** Define persistent, multi-run objectives managed through Automations and `rigwell loop` that track progress across scheduled iterations until completion criteria are met.
- **Automation Memory:** Retains structured cross-run notes and findings per automation so recurring jobs avoid repeating resolved investigations and carry context forward.

### Local Auto-Model Router & Savings Analytics
- Selecting model ID `auto` runs a lightweight local classifier over your configured candidate models per request, picks the cheapest candidate that clears the quality threshold, and keeps the remaining candidates as score-ordered fallbacks.
- **Savings Analytics:** Analytics records routing decisions (`policy`, `hard`, `routine`, `task_fit`, `fallback`) and estimates token/cost savings compared to always calling the highest-cost candidate.

## Tier 3: Browser Discovery, Code Providers & Localization

### Multi-tab embedded browser & localhost discovery
- The desktop side-pane browser now supports multiple tabs with independent navigation state.
- Automatic localhost port discovery scans active local dev servers on your machine so you can preview running apps with one click.

### Bitbucket & Azure DevOps code providers
- Added **Bitbucket** and **Azure DevOps** alongside GitHub and GitLab in `Settings > Code Providers`, supporting provider configuration, repository/PR workflows, and credential-store tokens.

### 8-locale UI internationalization
- The desktop interface now supports **8 locales**: English (`en`), Japanese (`ja` / 日本語), Korean (`ko` / 한국어), German (`de` / Deutsch), French (`fr` / Français), Spanish (`es` / Español), Italian (`it` / Italiano), and Polish (`pl` / Polski).
- Switch languages in **Settings > General**.

### Long-session verification suite
- Added an automated long-session parity verification suite covering multi-turn stability, budget/compaction behavior, and tool-loop continuity.

## Platform Packaging & Signing Parity

- **Windows x64 (`rigwell-setup-0.6.0-x64.exe`):** Every program file and installer plugin is Authenticode-signed by Scott Converse with a trusted timestamp for Smart-App-Control-clean installation.
- **macOS arm64 (`Rigwell-0.6.0-arm64.pkg`):** Signed with a Developer ID Installer and Application certificate, Apple-notarized, and stapled — installs cleanly via standard macOS Installer without Gatekeeper warnings.
- **Linux x64 (`rigwell-0.6.0-x86_64.AppImage`, `rigwell-0.6.0-amd64.deb`):** Brought up from 0.4.0 to full 0.6.0 feature parity with signed AppImage update/rollback support and Debian packaging.

## Upgrade notes and known limits

- Back up your `~/.rigwell` profile folder and retain your previous installer before upgrading.
- On macOS, `0.6.0` switches from an unsigned DMG to a signed, Apple-notarized, stapled `.pkg` installer that installs `Rigwell.app` into `/Applications`.
- Real connector registrations, Bitbucket/Azure DevOps credentials, remote SSH hosts, and local model hardware still depend on your own environment configuration.
- Hosted Stax remains [next-version work](next-version.md), outside this release.

The [0.5.2 release notes](release-0.5.2.md) describe the preceding Windows release.
