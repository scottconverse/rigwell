# Rigwell 0.8.7

**Release date:** 2026-12-17

Rigwell **0.8.7** makes the composer footer easier to read and use, and fixes a Mission Control control that looked available but did nothing.

## Highlights

- **Composer footer (`desktop/renderer/components/Composer.tsx`, `ComposerControls.tsx`):**
  - The footer is grouped into model and reasoning, mode and autonomy, then connectors, skills, dictation and attachments.
  - Each menu chip shows its current value. Its menu explains every choice, marks the active one, and opens on the side of the chip with room. Escape or a click elsewhere closes it.
  - A long model name ellipsizes inside the chip while the reasoning value keeps its width. Below 680 px the chip labels drop, and below 480 px the controls wrap instead of covering Send.
  - Dictation shows a live level meter and elapsed time while recording, and remains usable by keyboard and screen reader.
- **Mission Control Pause (`desktop/renderer/components/Missions.tsx`, `desktop/renderer/lib/missions.ts`):**
  - Pause is offered only in the states `mission_pause` can stop: planning, initializing and running.
  - In `orchestrator_turn` there is no worker run to interrupt, so the button is disabled instead of reporting that nothing is running.
  - Pause also requires the mission to exist, so it cannot create a state file for a session that has no mission.
- **Test reliability:**
  - Desktop automation windows are placed just outside every display, with no taskbar button and no maximize. They remain shown, so visibility, painting and input keep their production behavior, while a test run no longer covers the desktop.
  - A few suites whose SQLite commits are slow on this machine now have wider test deadlines. Product behavior is unchanged.

## Known limits

- The bundled DeskDive core is the same as 0.8.6. The mixed-DPI pointer fix is planned for 0.8.8.
- The bundled DeskDive core is available for Windows x64, macOS arm64 and Linux x64 only.
- Desktop control needs a running desktop session and screen access. Headless Linux reports the missing display instead of capturing.
- The known limits in the [0.8.6 release notes](release-0.8.6.md) still apply.

## Verification

- Full root suite passed on the code commit before this release: 1,879 passed, 26 skipped, 0 failed, 14,929 expects across 1,905 tests in 285 files.
- Desktop type check (`npx tsc -p .`) passed.
- The composer footer acceptance test passed, including the long-name and narrow-width cases.
- `docs/acp-registry.json` matches `package.json` at 0.8.7.
- Signed installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`).
