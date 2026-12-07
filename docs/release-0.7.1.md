# Rigwell 0.7.1 Release Notes

**Release date:** December 7, 2026  
**Platforms:** Windows x64 (Azure-signed NSIS `.exe`), macOS arm64 (Developer ID signed, Apple-notarized, stapled `.pkg`), Linux x64 (`.AppImage` and `.deb`)

## What Changed (Clean-Room Multi-Host PR Review)

### Full PR Review Support for Bitbucket Cloud, Azure DevOps, and Forgejo / Gitea (Decision 557)
- Extended `codeRepo()` in `src/worktree/pr.ts` to parse HTTPS and SSH remotes for **Bitbucket Cloud** (`bitbucket.org`), **Azure DevOps** (`dev.azure.com/{org}/{project}/_git/{repo}` and `ssh.dev.azure.com/v3/...`), and **Forgejo / Gitea** (`codeberg.org` and custom `forgejo`/`gitea` hosts), alongside GitHub and GitLab.
- Added clean-room REST PR review adapters in `src/review/providers-extended.ts` wired directly into `ReviewHost` (`src/review/host.ts`):
  - Loads PR metadata, changed files, comments/threads, CI statuses, and semantic diffs into `ReviewSnapshot`.
  - Publishes confirmed reviews (`COMMENT`, `APPROVE`, `REQUEST_CHANGES`) with stale head-SHA protection and explicit confirmation preserved.
  - Supports `keychain:`, 1Password `op://`, and provider token auth without external CLI dependencies (`gh`/`glab` remain supported for GitHub/GitLab).

## Verification
- Added `test/review/providers-extended.test.ts` with local fake HTTP servers covering Bitbucket Cloud, Azure DevOps (Basic PAT auth), and Forgejo (patch parsing + stale-head rejection) — `25/25` tests passing across `test/review/` (`240` assertions).
- `bun x tsc --noEmit`, ACP interop tests, and website build passing with 0 regressions.
- Signed and verified across Windows x64, macOS arm64 (Notarized Developer ID), and Linux x64.
