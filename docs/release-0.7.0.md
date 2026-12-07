# Rigwell 0.7.0 Release Notes

**Release date:** December 7, 2026  
**Platforms:** Windows x64 (Azure-signed NSIS `.exe`), macOS arm64 (Developer ID signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`)

## What Changed (Clean-Room, Zero New Runtime Dependencies)

### 1. Clean-Room Tailscale Discovery for Private Remote Access (`src/phone/tailscale.ts`)
- Discovers local Tailscale status (`tailscale status --json`), Tailnet IPv4/IPv6 (`100.x.y.z`), and MagicDNS hostname (`*.ts.net`) without modifying network config or opening public ports (preserving Decision 62).
- `PhoneAccess.status()` now reports `tailscale` metadata and the private `tailscaleUrl` (`https://<magicDns>:<port>`) when the phone companion TLS listener is active.

### 2. Clean-Room 1Password `op://` Secret Resolution (`src/storage/onepassword.ts`)
- Supports read-only `op://vault/item/field` references in `customModels[].apiKey` and code-provider tokens alongside `keychain:<name>` and `${ENV_VAR}`.
- Validates strict `op://` reference syntax before invoking `op read <ref> --no-newline` and caches resolved values in memory with a 60-second TTL.

### 3. Deterministic Unrequested-Dependency Gate (`src/review/dependency-gate.ts`)
- Pure, zero-LLM diff analyzer inspecting `package.json`, `Cargo.toml`, `requirements*.txt`, `pyproject.toml`, and `go.mod`.
- Distinguishes newly introduced external dependencies from version bumps and removals, prepending a high-risk **`New Dependencies` (`dependency-alert`)** review layer and `addedDependencies[]` list to `PrLayerManifest` so reviewers immediately catch unrequested packages before merging.

## Verification
- New unit and integration test suites: `test/phone/tailscale.test.ts`, `test/storage/onepassword.test.ts`, and `test/review/dependency-gate.test.ts` — 33/33 tests passing across `test/phone/`, `test/storage/onepassword.test.ts`, and `test/review/` (`297` assertions).
- `bun x tsc --noEmit`, ACP interop tests, and website build passing with 0 regressions.
- Signed and verified across Windows x64, macOS arm64 (Notarized Developer ID), and Linux x64.
