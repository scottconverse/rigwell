# Rigwell 0.8.2

**Release date:** 2026-12-08

Rigwell **0.8.2** fixes **reasoning effort on llama-server** and adds **Workstream templates per role** to the desktop start page.

## Highlights

- **llama-server Reasoning Effort (`src/adapters/chat.ts`, Decision 560):**
  - On llama-server (llama.cpp) with templates such as Qwen4 (which accepts `xhigh`, `high`, `low`, `off`), effort **off** sent no `reasoning_effort`, so the template defaulted to `high` and thinking stayed on; effort **medium** returned HTTP 400 (`reasoning_effort "medium" is not supported by the chat template, supported levels: low, high, xhigh`).
  - When an effort is set, the Chat Completions adapter (`generic-chat-completion-api`, default profile) now reads `GET <server root>/props` (`chat_template_caps.reasoning_effort_levels` / `reasoning_effort_rejected`). With caps, **off**/**none** sends `reasoning_effort: "none"`, and a rejected level maps to the nearest accepted level on `minimal < low < medium < high < xhigh < max`, ties going higher (medium becomes high on Qwen4). Without caps (OpenAI-compatible clouds, Ollama 404, LM Studio, older llama-server) the request is unchanged.
  - The probe has a 1.5 s timeout and never fails a turn. Results are cached per server root: caps 5 minutes, a definite miss (404/405/401/403 or 200 without caps) 1 hour, a transient failure (5xx/timeout/network) 30 seconds, and nothing is cached when the caller aborted. The remap is silent, with no notice to the user.
  - Reported by a Rigwell user on Reddit.
- **Workstream Templates per Role (`desktop/renderer/`, Decision 561):**
  - The **Start your workstream as `<role>`** page now shows the cards for the picked role: 19 templates in all (5 earlier plus 14 new), with a **Show all cards (19)** button under the cards that shows every template and a **Show only `<role>` cards** button that switches back. **Something else** shows all 19.
  - Cards wrap with no hidden sideways scroll, and descriptions always show.
  - Per role: Engineering 4, Product 4, Design 4, Finance 3, Marketing 4, Sales 5, Operations 5, Founder 4 (default role).
  - New cards: Bug Hunt and Fix, Code Cleanup, Feature Spec, User Research Synthesis, Design Review, Design System Audit, Landing Page, Budget and Forecast, Expense Review, Content Plan, Launch Campaign, Sales Outreach, Client Proposal, Process Guides.

![Workstream start page with the Sales role picked](https://scottconverse.github.io/rigwell/assets/workstream-templates.png)

## Verification

- `bun run typecheck` — 0 errors.
- llama-server effort behavior: unit and end-to-end tests (29 passing), including `/props` caps parsing, the off/none mapping, the nearest-level remap, the no-caps passthrough, and the probe cache durations.
- Live against llama-server build 13004 with Qwen4 35B-A3B: **off** produced the template effort off with 0 thinking characters; **medium** became **high** with no HTTP 400.
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`), and `SHA256SUMS.txt`.
