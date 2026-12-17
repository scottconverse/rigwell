# Rigwell 0.8.6

**Release date:** 2026-12-16

Rigwell **0.8.6** bundles DeskDive desktop control as a local connector, adds Ollama model pulls and updates to Model setup, loads personal skills in the Electron app, and shows model version tags in model listings.

## Highlights

- **DeskDive desktop control ships with Rigwell (`src/mcp/bundled.ts`, `scripts/fetch-deskdive.ts`):**
  - The connector catalog lists a fourth local connector, `rigwell.deskdive`, that runs DeskDive over stdio and exposes `desktop_observe`, `desktop_act`, `overlay_annotate`, `session_status`, `session_resume` and `session_stop`.
  - Installers carry the core under `resources/deskdive`. The packaging scripts fetch it from the pinned fork release `v0.2.0-rigwell.1` and verify the SHA-256 of each archive before staging, so a release build cannot silently pack a different binary.
  - The pinned core carries four fixes over upstream `lymvista/DeskDive`:
    - Scoped capture defaults to a 1280x720 window instead of a full screen.
    - Motor actions that press also finish with the matching release, so a click or key press cannot stay held.
    - Model timeouts are configurable with `model_timeout_secs` under `[routing]` instead of fixed at 60 seconds.
    - `deskdive doctor` describes AMD GPUs and their acceleration state instead of reporting them as missing.
  - Pinning covers Windows x64, macOS arm64 and Linux x64. A target with no pinned build stops the packaging step rather than shipping without the connector.
  - See [Desktop control](desktop-control.md) for install requirements, measured latency and the supported targets.
- **Ollama models in Model setup:**
  - Each Ollama server card has a **Pull / update** form, and each installed model row has an **Update** action that pulls its tag again.
  - Progress streams from `POST /api/pull`, the pull can be cancelled, and the local catalog refreshes when it finishes.
  - Cloud models are marked as spending credits and can be selected with **Use this one**.
- **Skills and model versions:**
  - Skill frontmatter is parsed with `js-yaml` instead of `Bun.YAML`, so personal skills load in the Electron app. Folded descriptions and nested `metadata:` parse under both runtimes, and a skill without a name falls back to its folder name.
  - Model listings append the model's version or variant tag to the display name, so two builds of the same model remain distinguishable. Generic tags such as `latest`, `cloud`, `serverless` and `default` are omitted.
- **Dictation and updates:**
  - Whistle, the built-in offline speech engine, is the default dictation backend. The first microphone click installs the engine and model, about 18 MB, once. An existing settings file with no working backend is migrated to Whistle once, and a later choice, including Off, is kept.
  - The title-bar update control stays visible as **Updates** and reports `Checking...`, `Update available`, `Downloading`, `Restart to install`, `Update failed` or `Update refused`. A failed check reports its own status, and packaged builds with automatic updates check on startup and every four hours.
- **Docs site:** the documentation site deploys from `main` on every content or version change, so the published pages track the current release.

## Known limits

- The bundled DeskDive core is available for Windows x64, macOS arm64 and Linux x64 only.
- The four DeskDive fixes are carried in the pinned fork build and are not yet in an upstream release. `scripts/fetch-deskdive.ts` returns to `lymvista/DeskDive` releases once they are merged there.
- Desktop control needs a running desktop session and screen access. Headless Linux reports the missing display instead of capturing.
- The known limits in the [0.8.5 release notes](release-0.8.5.md) still apply.

## Verification

- Root type check (`bunx tsc --noEmit -p .`) and desktop type check (`npx tsc --noEmit -p tsconfig.json`): 0 errors.
- `bun test` full suite passed on the release commit, and `docs/acp-registry.json` matches `package.json` at 0.8.6.
- `bun run deskdive:fetch -- --check` matched all three pinned archives by SHA-256.
- Main CI (`ci`, `platforms`) green on the release commit.
- The release folder passed `check-release.ts` before upload.
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`), and `SHA256SUMS.txt`.
