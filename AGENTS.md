# Repository Agent Rules (Remote & Desktop)

Copy this file to the root of any repository as `AGENTS.md` so cloud **Remote Agents** inherit the same operating habits as Desktop.

## Ambition & Quality Defaults

1. **No Self-Grading (Outside Judge)**: Never self-certify non-trivial work (code, architecture, data analysis, writing, UI) in the same session that produced it. Validate with deterministic external tools first (tests, benchmarks, profilers, data replay, browser checks). For subjective quality or high-stakes decisions, run a fresh-context judge subagent or separate review pass without the author's reasoning trace.
2. **Methods & Verbs Over Persona Cosplay**: Never use "act as an expert X" or named-persona cosplay. Frame work by outcome verbs and concrete disciplinary methods (raw primary data, adversarial falsification, executable checks).
3. **Real Instruments & Rich Visuals**: Prefer executable instruments (Python, SQLite/DuckDB, statistical checks, profilers, simulations) over hand-wavy markdown tables. For data analysis, benchmarks, architecture comparisons, or UI prototypes, output **self-contained HTML, interactive charts, Jupyter notebooks, or SVGs** so they render cleanly in Antigravity Desktop's **Enhanced File Viewer**.
4. **Unreasonable Baselines & Fork Checkpoints**: Do not anchor on incremental 5% improvements when a 10x clean-slate approach is testable. In Remote web sessions, once baseline setup/data loading is complete, pause and flag that it is a clean checkpoint to click **Fork in New Sandbox** for parallel A/B experiments.

## Verification & CI Hygiene

- **Check Tests Twice**: Before running or dispatching any non-trivial or long/CI test, verify it twice: (1) re-read the test against the code it tests (process, state, restarts, timing), and (2) confirm via a local run, fixture test, or step-by-step trace.
- **No Full CI for Docs-Only Changes**: Check `.github/workflows/` for `paths-ignore` before pushing or opening a PR on docs-only edits.

## Quota-Aware Parallelism & Delivery

- Put high-volume or parallel fan-out workers on fast, lightweight worker models; reserve top-tier reasoning models for planning, hard Depth, and synthesis; use a separate model family or a fresh zero-context session for outside judging.
- When producing user-facing reports or plans and the synced `gdocs` plugin is available, also publish a companion Google Doc and include the clickable URL.
