# Rigwell 0.8.3

**Release date:** 2026-12-09

Rigwell **0.8.3** makes the **Model setup** page follow Rigwell's dark and light themes, and signs the **Linux update** in every release.

## Highlights

- **Model setup follows the Rigwell theme (`desktop/renderer/components/model-setup/model-setup.css`):**
  - The Model setup page used the setup kit's own light colors, so it did not match the dark interface.
  - It now takes Rigwell's theme colors for text, panels, sunken fields, borders, accent buttons, warnings and status, and Rigwell's interface and code fonts.
  - Headings, buttons, inputs, chips and spacing use the same sizes as the rest of the app, in both the dark and the light theme.
- **Signed Linux updates (`desktop/packaging/sign-update.ts`, `desktop/packaging/check-release.ts`):**
  - The Linux AppImage is signed with the release key (Ed25519), and `latest-linux.yml` carries the signature, so the in-app updater accepts the update.
  - `sign-update.ts sign credman <file>` reads the private key from Windows Credential Manager (`Rigwell update signing key`) and never prints it.
  - New `check-release.ts <folder>` refuses a release folder with an unsigned Linux artifact, a signature that does not verify against the key the app embeds, a missing or different `.sig`, a wrong size or hash, or an incomplete `SHA256SUMS.txt`. See [Release updates](release-updates.md).

## Known limits

- If Model setup is the first page shown at start-up, its Local section can show a "not running" error until the page is opened again.
- The known limits in the 0.8.2 release notes still apply.

## Verification

- `bun run typecheck` — 0 errors.
- Release guard: `test/desktop/check-release.test.ts` (5 passing).
- The release folder passed `check-release.ts` before upload.
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`), and `SHA256SUMS.txt`.
