# Rigwell 0.8.1

**Release date:** 2026-12-07

Rigwell **0.8.1** completes the clean-room roadmap (`v0.6.3`–`v0.8.1`) with **Linear & Jira read-only issue adapters**, `rigwell exec --issue <KEY>` context injection, and a **minimal 1-model `PRD.md` refusal gate** backed by a repeatable evaluation benchmark.

## Highlights

- **Clean-Room Linear & Jira Issue Adapters (`src/connectors/issues/`, Decision 559):**
  - Pure `fetch` **Linear GraphQL** (`api.linear.app/graphql`) and **Jira Cloud REST v3** (`<site>.atlassian.net/rest/api/3`, with Atlassian Document Format to plain-text conversion).
  - Resolves credentials from OS Keychain (`keychain:<name>`), 1Password (`op://vault/item/field`), `${ENV_VAR}`, or standard env vars (`LINEAR_API_KEY`, `JIRA_API_TOKEN`, `JIRA_EMAIL`, `JIRA_SITE_URL`), with automatic token redaction on HTTP errors.
  - Opt-in read-only `GetIssue` and `ListIssues` tools (`src/tools/issues.ts`) automatically attached only when `issueTrackers` is configured in `settings.json`.
  - New `rigwell exec --issue <KEY>` flag (supporting `ENG-123`, `linear:ENG-123`, or `jira:PROJ-42`) that prepends structured `<issue ...>` context to headless runs.
- **Minimal 1-Model `PRD.md` Refusal Gate (`src/spec/prd-check.ts`, `src/cli/prd-check.ts`, `src/eval/prd-benchmark.ts`):**
  - Parses repo `PRD.md` (`## Product Principles` and `## Non-Goals`) and evaluates feature requests with a single configured model, returning `BUILD`, `ENABLEMENT`, or `ESCALATE` (failing safe to `ESCALATE` on malformed output).
  - Optional `--inbox` flag posts a standard Inbox link (`category: "mission"`, zero Inbox schema changes).
  - Backed by a repeatable 6-case golden benchmark in `src/eval/prd-benchmark.ts` covering `BUILD`, `ENABLEMENT`, and `ESCALATE`.

## Verification

- `bun x tsc --noEmit` — 0 errors.
- `test/connectors/issues.test.ts` — 3/3 passing (Linear GraphQL, Jira REST v3 + ADF, secret redaction, opt-in `GetIssue`/`ListIssues` tools, and `exec --issue` prompt loading).
- `test/spec/prd-check.test.ts` — 4/4 passing (`PRD.md` parsing, 1-model `BUILD`/`ENABLEMENT`/`ESCALATE` evaluation, fail-safe `ESCALATE`, standard `InboxStore` link posting, and 6/6 golden benchmark pass).
- `test/adapters/acp-client.test.ts`, `test/storage/acp-registry.test.ts`, and `test/e2e/acp-interop.test.ts` — 18/18 total passing (`114` assertions).
- Signed three-platform installers: Windows x64 (Azure Authenticode), macOS arm64 (signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`), and `SHA256SUMS.txt`.
