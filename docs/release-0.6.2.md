# Rigwell 0.6.2 Release Notes

**Release date:** December 6, 2026  
**Platforms:** Windows x64 (Azure-signed NSIS `.exe`), macOS arm64 (Developer ID signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`)

## What Changed

### Per-Model `customModels[].reasoningEffort` Now Honored Everywhere
In 0.6.1, setting `"reasoningEffort": "low"` on a local model entry in `customModels[]` was parsed and exposed in model metadata (`defaultReasoningEffort`), but session initialization fell straight through to `sessionDefaultSettings.reasoningEffort` (or `"high"`). Users who kept `"high"` as their default for cloud models silently sent `"high"` to local Ollama models as well.

0.6.2 fixes reasoning-effort precedence across the entire session lifecycle (Decision 554):

1. **Session start (`initialize_session`):** Explicit per-session `reasoningEffort` → selected model's `customModels[].reasoningEffort` → `sessionDefaultSettings.reasoningEffort` → `"high"`.
2. **Model switching (`update_session_settings`):** Switching to a custom model that declares its own `reasoningEffort` applies that model's effort automatically unless the caller also supplies an explicit `reasoningEffort`.
3. **Auto-Router, fallback, and subagents (`Session.effectiveEffort`):** When `model: "auto"` routes a turn, a fallback triggers, or a subagent spawns on a different model, Rigwell honors that concrete target model's `customModels[].reasoningEffort` instead of blindly inheriting the primary model's effort.
4. **Session reload (`load_session`):** Restores the saved session's `reasoningEffort`, falling back to the loaded model's `reasoningEffort` before `"high"`.

> **Note for `llama-server` (`llama.cpp`) users:** Rigwell sends `reasoning_effort` in the OpenAI-compatible request body, which Ollama honors natively. Some `llama-server` builds ignore the OpenAI `reasoning_effort` string unless you also pass `--reasoning-budget <tokens>` on the `llama-server` command line. Update: since 0.8.2 Rigwell reads llama-server's `/props` effort levels; see the [0.8.2 release notes](release-0.8.2.md).

## Verification

- Added end-to-end protocol and wire-payload regression suite `test/e2e/model-reasoning-effort.test.ts` (3 tests, 9 assertions) proving:
  - `customModels[].reasoningEffort` (`"low"`) overrides `sessionDefaultSettings.reasoningEffort` (`"high"`) on `initialize_session` and sends `reasoning_effort: "low"` over the wire.
  - Explicit `initialize_session` `reasoningEffort` still overrides `customModels[].reasoningEffort`.
  - Models omitting `reasoningEffort` fall back to `sessionDefaultSettings.reasoningEffort`, and switching via `update_session_settings` to a model with `"low"` automatically applies `"low"` on the wire.
- Full `bun test` suite and TypeScript typecheck passing with 0 regressions.
- Signed and verified across Windows x64, macOS arm64 (Notarized Developer ID), and Linux x64.
