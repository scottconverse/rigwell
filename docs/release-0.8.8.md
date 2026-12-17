# Rigwell 0.8.8

**Release date:** 2026-12-17

Rigwell **0.8.8** updates the bundled DeskDive core with the mixed-DPI pointer fix from upstream pull request 71.

## Highlights

- **Bundled DeskDive core (`scripts/fetch-deskdive.ts`):**
  - The pinned build is now `v0.2.0-rigwell.2`, built from upstream `acabc64` plus five open pull requests.
  - Pull request 71 keeps absolute pointer moves and readback in physical pixels when monitors use different scale factors. On a mixed-DPI desktop this removes the scaled offset that made pointer actions land away from the requested position.
  - The port is commit `21f6b73` (original `5c45103` by [@AbhijeetKumar1505](https://github.com/AbhijeetKumar1505)); the added coverage is commit `2d0e18b`. The pull request is still open upstream, and the release notes credit the reporter.
  - The four earlier patches are unchanged: scoped capture (37), Dexter click completion (38), configurable model deadline (40) and GPU reporting (42).
  - The macOS archive was rebuilt for this release even though pull request 71 touches only the Windows backend, so its product code matches `v0.2.0-rigwell.1`. The Linux archive was rebuilt from the new tag.
- **Documentation:** the install guide, user manual, registry, update guide and desktop guide name 0.8.8.

## Known limits

- The bundled DeskDive core is available for Windows x64, macOS arm64 and Linux x64 only.
- The five DeskDive pull requests are still open upstream. The pin returns to `lymvista/DeskDive` when they are merged.
- Desktop control needs a running desktop session and screen access. Headless Linux reports the missing display instead of capturing.
- The known limits in the [0.8.7 release notes](release-0.8.7.md) still apply.

## Verification

- DeskDive Windows x64: `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked` passed with 312 passed, 0 failed, 7 ignored.
- The new mixed-DPI mapping test covers a negative-origin layout with 125% and 150% monitors. The ignored hardware test passed on the two-monitor mixed-DPI desktop, and fails without the guard.
- `bun run deskdive:fetch -- --check` verified all three pinned archives against the published `SHA256SUMS.txt`.
- Full root suite: 1,879 passed, 26 skipped, 0 failed, 14,929 expects across 1,905 tests in 285 files (835.81 s).
- Signed installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`).
