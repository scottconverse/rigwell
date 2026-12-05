# Rigwell

Rigwell is a local workbench for coding agents. Use a desktop app, terminal, or headless CLI/ACP interface to work with your models, coordinate persistent Workstreams, run staged Missions, inspect changes, and create or auto-fix pull requests with explicit confirmation. Repositories stay ordinary files and Git branches. Cloud connections send context to the providers you configure.

[Website](https://scottconverse.github.io/rigwell/) · [Windows 0.6.1 (.exe)](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-setup-0.6.1-x64.exe) · [macOS 0.6.1 (.pkg)](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/Rigwell-0.6.1-arm64.pkg) · [Linux 0.6.1 (AppImage)](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-x86_64.AppImage) · [Linux 0.6.1 (.deb)](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-amd64.deb) · [User manual](docs/user-manual.md) · [Contributing](docs/contributing.md)

## What it does

- **Persistent Workstreams & Tasks:** Coordinate a lead and reusable member sessions with isolated Git worktrees, shared-folder version history, structured Workstream Tasks, and PR Auto-Fix workflows.
- **Models & Local Auto-Model Router:** Use direct provider APIs, signed-in official coding clients, or compatible local endpoints. Configure the `auto` model router to score candidates per turn, pick the cheapest qualifying model, and track savings in Analytics.
- **Desktop Workbench:** Multi-window support and split-pane tiling, conversation, files, terminal, multi-tab embedded browser with localhost dev-server discovery, PR Layer Manifests and moved-code diff review, Missions, Inbox, and 8-locale UI internationalization (English, Japanese, Korean, German, French, Spanish, Italian, Polish).
- **Headless CLI, ACP & Standalone Tools:** Scriptable `rigwell exec` with `--output-format text|json|stream-json|stream-jsonrpc|acp`, `--input-format stream-json`, tool selectors (`--list-tools`, `--only-tools`, `--add-tools`, `--remove-tools`), prompt/file/worktree flags (`-f`, `-w`, `--append-system-prompt*`), plus standalone `rigwell doctor`, `rigwell mcp`, and `rigwell loop` CLIs.
- **Built-in Tools, Automations & Code Providers:** `WebSearch` and `GenerateDroid` agent tools, Continuous Session Goals and Automation Memory, configurable MCP connectors, plugins, GitHub/GitLab/Bitbucket/Azure DevOps code providers, local profiles, policy and spend limits, project wiki, and evaluation history.

## Quick start

Download **Rigwell 0.6.1** for your platform:

- **Windows (x64):** [rigwell-setup-0.6.1-x64.exe](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-setup-0.6.1-x64.exe) — signed, Smart-App-Control-clean NSIS installer.
- **macOS (arm64):** [Rigwell-0.6.1-arm64.pkg](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/Rigwell-0.6.1-arm64.pkg) — signed, Apple-notarized, stapled installer package.
- **Linux (x64):** [rigwell-0.6.1-x86_64.AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-x86_64.AppImage) or [rigwell-0.6.1-amd64.deb](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-amd64.deb).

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

[0.6.0 Release Notes](docs/release-0.6.1.md) · [Authentication](docs/auth.md) · [Workstreams](docs/workstreams.md) · [Review](docs/review.md) · [Evaluations](docs/evaluations.md) · [Release updates](docs/release-updates.md) · [Specification](spec/harness-spec.md) · [Design decisions](docs/decisions.md)

To build the public site, run `bun run site:build` and `bun run site:preview`, then open `http://127.0.0.1:4173/rigwell/`. See [website maintenance](website/README.md).

## Project status

The current release is **0.6.1** across all three platforms: **Windows x64** (signed, Smart-App-Control-clean NSIS installer), **macOS arm64** (signed, Apple-notarized, stapled `.pkg`), and **Linux x64** (`.AppImage` and `.deb`).

Version **0.6.1** brings full Tier 1–3 parity: headless CLI `json`/`stream-json`/`acp` modes, tool/prompt/file/worktree flags, standalone `doctor`/`mcp`/`loop` CLIs, `WebSearch`, `GenerateDroid`, Workstream Tasks, PR Auto-Fix & PR Layer Manifests with moved-code diff, Multi-window & split-pane tiling, Continuous Session Goals & Automation Memory, Local Auto-Model Router & Savings Analytics, Multi-tab Browser with localhost dev-server discovery, Bitbucket & Azure DevOps code providers, and 8-locale UI internationalization. See the [0.6.1 release notes](docs/release-0.6.1.md) for full details and verification.

Current acceptance evidence and remaining work are tracked in [the handoff](docs/handoff/HANDOFF.md). Hosted Stax is [next-version work](docs/next-version.md), outside this release.

## Contributing

Read the [contribution guide](docs/contributing.md), use fake providers in tests, and keep credentials and private runtime data out of Git. Report reproducible issues with the relevant version and platform.

## License

[GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only). Third-party attribution, including the source of adapted protocol type shapes, is retained in [NOTICE](NOTICE).
