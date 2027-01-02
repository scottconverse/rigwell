# Rigwell 0.9.1

**Release date:** 2027-01-01 (release candidate staged locally; publication awaits owner release step)

Rigwell **0.9.1** rolls up the post-0.9.0 model/ACP reliability work, optional SearXNG web search, the upstream **DeskDive v0.5.2** pin with Windows signing and MCP guidance, and three targeted maintenance fixes.

## Highlights

- **Optional SearXNG provider for `WebSearch` (`src/tools/web-search.ts`, commit `3b2f3c8`):**
  - Set `webSearch.provider` to `"searxng"` and `webSearch.baseUrl` (or `SEARXNG_BASE_URL`) to query a SearXNG instance with JSON output; `webSearch.apiKey` is optional and sent as a Bearer token. DuckDuckGo remains the default.
- **Resilient session model resolution and ACP model selection (commit `6aae84a`):**
  - Sessions resolve model ids against current settings on every use, fall back cleanly when a configured or saved model disappears, and refresh the desktop picker on open with unavailable reasons shown.
  - ACP profiles strip inherited provider API keys and select their configured model via `session/set_model` or `session/set_config_option`.
- **Selectable Session Defaults fallback editor (commit `97a901e`):**
  - Replaced the raw ID textarea with an ordered list of selected fallback profiles (Up, Down, Remove), an Available models picker, a collapsed manual ID entry, and save validation.
- **ACP reasoning effort mapping, model discovery, and `xhigh` (commit `e1cfc30`):**
  - Maps requested reasoning effort onto `thought_level`, `effort`, `reasoning_effort`, `reasoning`, or `reasoningeffort` ACP config options; derives default effort from trailing `minimal|low|medium|high|xhigh|max` suffixes in ACP model ids (after `-`, `_`, `:`, or as the whole id).
  - Adds `discoverAcpModels`, the `model_setup_acp_models` RPC, and a **Discover models** button in the desktop custom model editor.
  - Adds `xhigh` to the desktop Composer, Session Defaults, and TUI reasoning controls.
- **Upstream DeskDive `v0.5.2` pin, Windows signing, and MCP guidance (`scripts/fetch-deskdive.ts`, `desktop/packaging/package-win-signed.ts`, `src/mcp/deskdive-hints.ts`, `src/mcp/tool.ts`):**
  - Moves the pinned DeskDive core from `scottconverse/DeskDive` `v0.2.0-rigwell.2` back to upstream `lymvista/DeskDive` `v0.5.2` across Windows x64, Linux x64, and macOS arm64 (all three SHA-256 digests verified).
  - Signs the unsigned upstream Windows `deskdive.exe` during `package:win:signed` via `fetch:deskdive -- --sign`.
  - Adds a lightweight DeskDive hint layer in Rigwell's MCP tool bridge that reminds models to pass `monitor_id` and `max_size` on multi-monitor `desktop_observe` calls and appends a HUD-resume note when a session is paused by local input (`physical_takeover`).
- **Maintenance improvements:**
  - **Workstream archive integration-worktree cleanup (`src/workstreams/index.ts`):** Opt-in `cleanupWorktrees` during `archiveWorkstream` now safely removes a clean integration worktree (via `manager.isSafeToRemove`) while keeping the Git branch; default archive and dirty worktrees preserve it.
  - **Scoped test orphan cleanup (`test/cleanup.ts`, `test/cleanup-watchdog.ts`, `test/preload.ts`):** Tightened browser orphan reaping so live browsers owned by concurrent test runs are never killed; only descendants, processes matching this run's unique home marker, or reparented/parentless orphans past cutoff are reaped.
  - **Reliable e2e deadlines (`test/e2e/inproc.ts`, `test/e2e/guards.test.ts`, `test/e2e/worktree.test.ts`, `test/workstreams/integration.test.ts`):** Diagnosed the `guards.test.ts` polling timeout (`9` sequential Git Bash `Execute` calls exceeding `inproc.ts`'s hardcoded `20 s` wait and leaking into the next test), switched the polling test to `Read` on a file updated between polls, added `inproc.close()` teardown in `afterEach`, and aligned sibling real-session/Git Bash deadlines.
- **Pre-release audit security fixes (decisions 583 and 584):**
  - `WebSearch` (`src/tools/web-search.ts`) now trusts project-level `webSearch` settings only in explicitly trusted folders, preventing an untrusted repository from redirecting a user's `apiKey` to another `baseUrl`.
  - `nativeEnvironment` (`src/adapters/native-cli.ts`, shared with ACP) now strips provider, cloud, search, code-host, and generic secret env vars (`ANTHROPIC_*`, `OPENAI_*`, `AZURE_OPENAI_*`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `AWS_*`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `SERPER_API_KEY`, `GITHUB_TOKEN`, `GH_TOKEN`, `GITLAB_TOKEN`, `LINEAR_API_KEY`, `RIGWELL_*(TOKEN|KEY|SECRET|PASSWORD)`, and common `*_API_KEY`/`*_ACCESS_TOKEN`/`*_AUTH_TOKEN`/`*_SECRET_KEY`/`*_CLIENT_SECRET`/`*_BEARER_TOKEN` suffixes) while preserving `HOME`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, and `RIGWELL_HOME`.
  - `refreshModels` (`src/daemon/connection.ts`) reloads only user/org/runtime settings mid-session so repository `.rigwell/settings.json` edits cannot redirect or inject `customModels` without re-approval, and preserves captured models when settings contain invalid JSON, non-object JSON, or an unreadable runtime file.
  - `contentImages` (`src/mcp/client.ts`) bounds base64 length before decoding and enforces per-result image count (`MAX_MCP_IMAGES = 10`) and cumulative decoded-byte (`MAX_MCP_TOTAL_IMAGE_BYTES`) limits.
  - `archiveWorkstream` (`src/workstreams/index.ts`) catches integration worktree removal failures so archiving still finishes cleanly, and `src/adapters/acp-client.ts` reads the package version dynamically instead of reporting `0.8.0`.
- **Docs and roadmap cleanup:**
  - Updated `docs/auth.md` suffix phrasing to match `effortFromAcpModelId`.
  - Updated `docs/next-version.md` and handoff docs to mark NV-001, NV-002, and the OpenCode vs. Rigwell eval as dropped at the owner's request.

## Known limits

- DeskDive `v0.5.2` upstream captures the entire virtual desktop by default unless `monitor_id` and `max_size` are passed, and local mouse/keyboard input pauses the session until a human clicks **Resume** in the local DeskDive HUD.
- The Chat Completions adapter still sends MCP tool results as text only (images are omitted for non-image-capable models and not yet forwarded on that adapter path).
- `test/parallel.test.ts:287` (one-off CI flake) and the single unexplained blank-renderer occurrence remain uninvestigated unless they recur.
- On Windows, headless Chromium UI test files must be run one at a time.
- macOS `.pkg` signing runs via `scottconverse-apps/rigwell-macos-signing` against the pushed `v0.9.1` release tag and is triggered after the owner approves tagging `v0.9.1`.

## Verification

- DeskDive `v0.5.2` SHA-256 verification passed for Windows x64, Linux x64, and macOS arm64 (`bun run deskdive:fetch -- --check --target ...`).
- Root and desktop typechecks, affected test suites, full root test suite, site build, CI (`ci`, `website`, `platforms`), cross-model Claude Sonnet 5.6 (Medium) audit, and signed Windows/Linux artifact staging are recorded in the end-of-wave report before tag publication.
