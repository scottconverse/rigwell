# Rigwell 0.9.0

**Release date:** 2026-12-26

Rigwell **0.9.0** closes the loop on approved specifications. A session that starts from a spec handoff, or approves a plan in place, now records a convergence report before it reports the work as done. The release also bounds desktop test shutdown and documents both changes.

## Highlights

- **Convergence for approved specs (`src/agent/extra-tools.ts`, `src/agent/session.ts`, `src/agent/handoff.ts`, `src/daemon/connection.ts`, `src/storage/session-settings.ts`):**
  - A spec handoff or an approved in-session plan gives the session a `specContext` with the title and saved spec path.
  - That session gets the `Converge` tool beside `ExitSpecMode`. The tool takes a `status` of `converged` or `gaps` and a report.
  - `converged` writes `# Convergence: <title>`, `Status: **Converged**`, and the report beside the spec as `<spec>-convergence.md`. When the spec has no path, the file is `YYYY-MM-DD-<slug>-convergence.md` in the spec save folder. The result tells the agent it can report the work as done.
  - `gaps` writes the same file with `Status: **Gaps remain**` and tells the agent to close each gap, verify it, and call Converge again. An invalid status or an empty report is refused and writes nothing.
  - `specContext` is persisted in session settings and restored by `load_session`, so a resumed handoff keeps the tool.
  - The handoff brief and the approval result both ask for the call before the agent reports completion.
  - A session without a spec context is not offered the tool, and the tool is not available inside a Script.
- **Bounded Electron test shutdown (`test/desktop/helpers.ts`):**
  - `closeElectron` now caps its wait at 30 seconds. On Windows it force-kills the app tree with `taskkill /pid <pid> /T /F`; elsewhere it sends `SIGKILL`. It then waits up to five seconds for exit.
  - The change removes the pre-existing 180-second hook timeout in `test/desktop/electron-live-status.test.ts`; the file now passes in about 39 seconds.
- **Docs, CI, and tests:**
  - The user manual and desktop feature table describe convergence, the report location, and the glossary term.
  - Docs-only pushes no longer start the full `ci` and `platforms` workflows, while the website workflow still runs.
  - `test/agent/spec-converge.test.ts` covers naming, tool visibility, gaps, convergence, in-session approval, invalid verdicts, and a spec outside the save folder.
  - `test/e2e/wave3-connection.test.ts` covers the handoff brief and keeping Converge after a resume.
  - The worktree end-to-end and housekeeping tests and the secret-scan false-positive test now have 30-second deadlines. Each runs several real Git or session operations and can exceed the 5-second default on a loaded Windows desktop.

## Known limits

- Convergence is an instruction and a recorded report, not an independent verifier. The harness saves the mapping and enforces the status values, but it does not compare the report with the diff.
- A session that never receives a spec context does not get the Converge tool.
- A report is saved beside the spec when the spec path is known; otherwise it goes in the configured spec save folder.
- The bundled DeskDive core remains `v0.2.0-rigwell.2`; the limits in the [0.8.8 release notes](release-0.8.8.md) still apply.
- The end-to-end deadline flake in `test/e2e/guards.test.ts` remains.

## Verification

- `bun run typecheck` passed.
- Desktop `npx tsc -p .` passed.
- Affected tests passed: `test/agent/spec-converge.test.ts`, `test/agent/phase5-wiring.test.ts`, `test/e2e/wave3-connection.test.ts`, `test/e2e/worktree.test.ts`, `test/worktree/ops.test.ts`, `test/agent/wave3-harness.test.ts`, and `test/release/version-consistency.test.ts`.
- Full root suite in CI: 1,818 passed, 121 skipped, 0 failed across 1,939 tests in 288 files. The Linux test job skips Windows-only tests; the separate `desktop` job passed.
- Site build: 64 documentation pages.
- Release folder passed `desktop/packaging/check-release.ts`.
- Signed installers: Windows x64 (Azure Authenticode, every program file and installer plugin), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` with `.sig`, and `.deb`), and `SHA256SUMS.txt`.
