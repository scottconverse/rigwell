# Rigwell 0.6.1

Patch release improving local and custom model stream recovery and failover across Windows, macOS, and Linux.

## Downloads

- **Windows (x64, Azure Trusted Signing):** [rigwell-setup-0.6.1-x64.exe](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-setup-0.6.1-x64.exe) (installer and all 19 PE binaries signed by Scott Converse)
- **macOS (arm64, Developer ID signed, Apple-notarized, and stapled):** [Rigwell-0.6.1-arm64.pkg](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/Rigwell-0.6.1-arm64.pkg)
- **Linux (x64):** [rigwell-0.6.1-x86_64.AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-x86_64.AppImage) · [rigwell-0.6.1-amd64.deb](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/rigwell-0.6.1-amd64.deb)
- **Checksums:** [SHA256SUMS.txt](https://github.com/scottconverse/rigwell/releases/download/v0.6.1/SHA256SUMS.txt)

## What changed since 0.6.0

- **Faster local/custom model stall recovery (`src/agent/guards.ts`, `src/adapters/retry.ts`):** Lowered the default `streamIdleTimeoutMs` for custom and local endpoints (Ollama, LM Studio, llama.cpp, OpenRouter, etc.) from 10 minutes (`600,000 ms`) to **2 minutes (`120,000 ms`)**, capped by `llmRequestTimeout`, while keeping `hardResponseLimitMs` at 10 minutes so active long-running responses are never cut off.
- **Bounded idle retries for prompt router/fallback handoff:** Capped `cause: "idle"` retries at **2 attempts** (1 retry, matching `hard_limit`), reducing worst-case failover time to a backup model from ~40 minutes to ~4 minutes when a local model stalls.
- **Documentation & local Ollama guidance:** Updated `README.md`, `docs/install.md`, `docs/user-manual.md`, and the public landing page to `0.6.1`, including guidance on setting `reasoningEffort: "low"` for local Ollama reasoning models (such as Inkling 2 Mini and Qwen 3.8 27B) for fast, reliable tool execution.

For the full list of features introduced in the `0.6.x` series (CLI `json`/`stream-json`/`acp`, `doctor`/`mcp`/`loop`, `WebSearch`, `GenerateDroid`, Workstream Tasks & PR Auto-Fix, Multi-window & Split-pane tiling, Continuous Session Goals & Automation Memory, Local Auto-Model Router & Savings Analytics, Multi-tab Browser + localhost discovery, Bitbucket/Azure DevOps, and 8-locale i18n), see [0.6.0 release notes](release-0.6.0.md).
