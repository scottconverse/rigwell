# Rigwell

Rigwell is a local workbench for coding agents. [A Fork Commons project](https://forkcommons.org/projects/rigwell.html). Use a desktop app, terminal, or headless CLI/ACP interface to work with your models, coordinate persistent Workstreams, run staged Missions, inspect changes, and create or auto-fix pull requests with explicit confirmation. Repositories stay ordinary files and Git branches. Cloud connections send context to the providers you configure.

[Website](https://scottconverse.github.io/rigwell/) · [Windows 0.9.1 (.exe)](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-setup-0.9.1-x64.exe) · [macOS 0.9.1 (.pkg)](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/Rigwell-0.9.1-arm64.pkg) · [Linux 0.9.1 (AppImage)](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-x86_64.AppImage) · [Linux 0.9.1 (.deb)](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-amd64.deb) · [User manual](docs/user-manual.md) · [Release 0.9.1 notes](docs/release-0.9.1.md) · [Contributing](docs/contributing.md)

## What it does

- **Persistent Workstreams & Tasks:** Coordinate a lead and reusable member sessions with isolated Git worktrees, shared-folder version history, structured Workstream Tasks, and PR Auto-Fix workflows.
- **Models & Local Auto-Model Router:** Use direct provider APIs, signed-in official coding clients, or compatible local endpoints. Configure the `auto` model router to score candidates per turn, pick the cheapest qualifying model, and track savings in Analytics.
- **Desktop Workbench:** Multi-window support and split-pane tiling, conversation, files, terminal, multi-tab embedded browser with localhost dev-server discovery, PR Layer Manifests and moved-code diff review, Missions, Inbox, and 8-locale UI internationalization (English, Japanese, Korean, German, French, Spanish, Italian, Polish).
- **Headless CLI, ACP & Standalone Tools:** Scriptable `rigwell exec` with `--output-format text|json|stream-json|stream-jsonrpc|acp`, `--input-format stream-json`, tool selectors (`--list-tools`, `--only-tools`, `--add-tools`, `--remove-tools`), prompt/file/worktree flags (`-f`, `-w`, `--append-system-prompt*`), plus standalone `rigwell doctor`, `rigwell mcp`, and `rigwell loop` CLIs.
- **Built-in Tools, Automations & Code Providers:** `WebSearch` and `GenerateDroid` agent tools, Continuous Session Goals and Automation Memory, configurable MCP connectors, plugins, GitHub/GitLab/Bitbucket/Azure DevOps code providers, local profiles, policy and spend limits, project wiki, and evaluation history.

## Quick start

Download **Rigwell 0.9.1** for your platform (see the [0.9.1 release notes](docs/release-0.9.1.md)):

- **Windows (x64):** [rigwell-setup-0.9.1-x64.exe](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-setup-0.9.1-x64.exe), signed, Smart-App-Control-clean NSIS installer.
- **macOS (arm64):** [Rigwell-0.9.1-arm64.pkg](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/Rigwell-0.9.1-arm64.pkg), signed, Apple-notarized, stapled installer package.
- **Linux (x64):** [rigwell-0.9.1-x86_64.AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-x86_64.AppImage) or [rigwell-0.9.1-amd64.deb](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-amd64.deb).

Then follow the [installation guide](docs/install.md) and [first-task walkthrough](docs/user-manual.md#new-user-guide). Configure a model connection before starting a task. Do not paste credentials into a conversation.

For a source checkout, install Bun 1.4.4, Git and ripgrep:

```sh
git clone https://github.com/scottconverse/rigwell.git
cd rigwell
bun install
bun src/cli/main.ts --help
bun src/cli/main.ts doctor
bun src/cli/main.ts eval tasks
```

Desktop development also requires Node 22:

```sh
cd desktop
npm ci
cd ..
bunx tsc --noEmit -p .
bun test
```

On Windows, if Electron is missing after installation, run `node node_modules/electron/install.js` from `desktop`. See [desktop development](docs/desktop.md) for build and launch commands. The packaged desktop app includes its runtime but does not install a global terminal command.

## Documentation

The [full user manual](docs/user-manual.md) includes new-user onboarding, a nontechnical-user guide, everyday workflows, technical configuration, troubleshooting, recovery and architecture with Mermaid diagrams.

[0.9.1 Release Notes](docs/release-0.9.1.md) · [Authentication](docs/auth.md) · [Workstreams](docs/workstreams.md) · [Review](docs/review.md) · [Evaluations](docs/evaluations.md) · [Release updates](docs/release-updates.md) · [Specification](spec/harness-spec.md) · [Design decisions](docs/decisions.md)

To build the public site, run `bun run site:build` and `bun run site:preview`, then open `http://127.0.0.1:4173/rigwell/`. See [website maintenance](website/README.md).

## Project status

The current release candidate is **0.9.1** across all three platforms (latest published release: **0.9.0**): **Windows x64** (signed, Smart-App-Control-clean NSIS installer), **macOS arm64** (signed, Apple-notarized, stapled `.pkg`), and **Linux x64** (`.AppImage` and `.deb`).

Version **0.9.1** rolls up optional SearXNG web search, resilient session model resolution, ACP model selection, reasoning-effort mapping, and model discovery with `xhigh`, the selectable Session Defaults fallback editor, the upstream DeskDive `v0.5.2` pin with Windows signing and MCP guidance, and three targeted maintenance fixes; see the [0.9.1 release notes](docs/release-0.9.1.md).

Version **0.9.0** closes the loop on approved specs: after a spec handoff or an approved plan, the agent records a convergence report beside the spec before it reports the work as done, and keeps working when gaps remain. It also bounds desktop test shutdown; see the [0.9.0 release notes](docs/release-0.9.0.md).

Version **0.8.9** adds **Workstream integration branches** and approved member shell. A proposal can create a persistent integration branch with validators; scoped members branch from it; `SyncAgent` syncs an idle member, and `MergeAgent` runs the validators before an approved merge. It also adds exact per-member commands, optional full shell, and an idle check on sync; see the [0.8.9 release notes](docs/release-0.8.9.md).

Version **0.8.8** updated the bundled DeskDive core with the mixed-DPI pointer fix from upstream pull request 71; see the [0.8.8 release notes](docs/release-0.8.8.md).

Version **0.8.7** improved the composer footer and fixed Mission Control Pause; see the [0.8.7 release notes](docs/release-0.8.7.md).

Version **0.8.6** bundled DeskDive desktop control, added Ollama model pulls, loaded personal skills in the desktop app, and showed model version tags; see the [0.8.6 release notes](docs/release-0.8.6.md).

Version **0.8.5** adds persistent **agent memory**: project, workstream and mission notes; relevance-ranked context; guided audit and hash-safe repair; lexical, semantic and hybrid search; trash restore; redacted sharing; sync; ACP access; a `rigwell memory` CLI; and a desktop Memory browser; see the [0.8.5 release notes](docs/release-0.8.5.md).

Version **0.8.4** stopped false stalls on local model servers (requests waiting in line for a slot are no longer cut off), gave long sessions more room between compactions, and added copy, find in chat, message history, edit, rewind, fork, right-click menus and built-in offline dictation; see the [0.8.4 release notes](docs/release-0.8.4.md).

Version **0.8.3** made the **Model setup** page follow Rigwell's dark and light themes and signed the Linux update in every release; see the [0.8.3 release notes](docs/release-0.8.3.md).

Version **0.8.2** fixed **reasoning effort on llama-server**: Rigwell reads the server's `/props` effort levels and sends `reasoning_effort: "none"` for off/none and the nearest accepted level for a rejected one, leaving other servers unchanged (Decision 560). It also adds **Workstream templates per role**: the start page shows 19 template cards for the picked role, with a **Show all cards** toggle (Decision 561). See the [0.8.2 release notes](docs/release-0.8.2.md) for full details and verification.

Version **0.8.1** added clean-room **Linear & Jira** read-only issue adapters and a minimal 1-model **`PRD.md` refusal gate** (Decision 559); see the [0.8.1 release notes](docs/release-0.8.1.md).

Current acceptance evidence and remaining work are tracked in [the handoff](docs/handoff/HANDOFF.md). Hosted Stax is [next-version work](docs/next-version.md), outside this release.

## Contributing

Read the [contribution guide](docs/contributing.md), use fake providers in tests, and keep credentials and private runtime data out of Git. Report reproducible issues with the relevant version and platform.

## License

[GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only). Third-party attribution, including the source of adapted protocol type shapes, is retained in [NOTICE](NOTICE).
