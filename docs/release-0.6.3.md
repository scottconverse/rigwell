# Rigwell 0.6.3 Release Notes

**Release date:** December 7, 2026  
**Platforms:** Windows x64 (Azure-signed NSIS `.exe`), macOS arm64 (Developer ID signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`)

## What Changed

### Vendor-Neutral ACP Shorthand & Official Registry Readiness (Decision 555)
- Added `rigwell acp [options]` as a first-class CLI subcommand shorthand for `rigwell exec --output-format acp`, making Rigwell trivial to wire into any Agent Client Protocol (ACP) v1 editor or client (`["rigwell", "acp"]`).
- Added machine-readable ACP Registry manifest at `docs/acp-registry.json` (`protocolVersion: 1`, `AGPL-3.0-only`, pointing to signed 3-platform releases and `SHA256SUMS.txt`) and vendor-neutral ACP client setup documentation in `docs/clients.md`.
- Added end-to-end stdio interop test suite `test/e2e/acp-interop.test.ts` verifying `initialize`, `session/new`, `session/set_mode`, `session/prompt`, `session/list`, `session/close`, clean EOF exit, and manifest/version parity.

## Verification
- `bun x tsc --noEmit`, `test/cli/acp.test.ts`, `test/e2e/acp-interop.test.ts`, `test/e2e/model-reasoning-effort.test.ts`, and full CI passing with 0 regressions.
- Signed and verified across Windows x64, macOS arm64 (Notarized Developer ID), and Linux x64.
