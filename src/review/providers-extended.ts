// Clean-room REST PR review adapters for Bitbucket Cloud, Azure DevOps, and Forgejo/Gitea.
// Uses native fetch against public provider REST APIs; never embeds third-party frameworks or telemetry.
import { codeProviderToken } from "../auth/code-providers.ts";
import { lookupCredential } from "../storage/credentials.ts";
import { OP_PREFIX, lookupOnePasswordSecret } from "../storage/onepassword.ts";
import { loadSettings } from "../storage/settings.ts";
import type { CodeRepo } from "../worktree/pr.ts";
import { diffLines, type ReviewComment, type ReviewFile, type ReviewSnapshot } from "./local.ts";
import { semanticDiff } from "./semantic.ts";

export interface ExtendedProviderDeps {
  fetch?: typeof fetch;
  apiRoot?: (repo: CodeRepo) => string;
  token?: (provider: CodeRepo["provider"]) => string | undefined | Promise<string | undefined>;
}

export interface ExtendedPrSummary {
  number: number;
  title: string;
  state: string;
  url: string;
  baseSha: string;
  headSha: string;
}

async function resolveToken(repo: CodeRepo, cwd: string, deps: ExtendedProviderDeps): Promise<string> {
  if (deps.token) {
    const t = await deps.token(repo.provider);
    if (t) return t;
  }
  if (repo.provider === "forgejo") {
    const stored = lookupCredential("forgejo") ?? process.env.FORGEJO_TOKEN ?? process.env.GITEA_TOKEN;
    const resolved = stored?.startsWith(OP_PREFIX) ? lookupOnePasswordSecret(stored) : stored;
    if (resolved) return resolved;
    throw new Error("Connect forgejo (store token with `rigwell credential set forgejo` or set FORGEJO_TOKEN)");
  }
  const token = await codeProviderToken(repo.provider as "bitbucket" | "azure-devops", loadSettings({ cwd }).settings);
  if (!token) throw new Error(`Connect ${repo.provider} to load PR reviews`);
  return token;
}

function defaultApiRoot(repo: CodeRepo): string {
  if (repo.provider === "bitbucket") return "https://api.bitbucket.org/2.0";
  if (repo.provider === "azure-devops") return `https://${repo.host}`;
  return `https://${repo.host}/api/v1`;
}

function authHeader(repo: CodeRepo, token: string): string {
  if (repo.provider === "azure-devops") return `Basic ${Buffer.from(`:${token}`).toString("base64")}`;
  if (repo.provider === "forgejo") return `token ${token}`;
  return `Bearer ${token}`;
}

async function restJson(repo: CodeRepo, cwd: string, route: string, deps: ExtendedProviderDeps, opts: { method?: string; body?: unknown; accept?: string } = {}): Promise<any> {
  const token = await resolveToken(repo, cwd, deps);
  const root = deps.apiRoot?.(repo) ?? defaultApiRoot(repo);
  const res = await (deps.fetch ?? fetch)(root + route, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: {
      Authorization: authHeader(repo, token),
      Accept: opts.accept ?? "application/json",
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${repo.provider} API returned HTTP ${res.status}`);
  return opts.accept === "text/plain" ? res.text() : res.json();
}

function splitAzdoProject(repo: CodeRepo): { org: string; project: string; repoName: string } {
  const parts = repo.project.split("/");
  if (parts.length < 3) throw new Error(`Invalid Azure DevOps project path: ${repo.project}`);
  return { org: parts[0]!, project: parts[1]!, repoName: parts[2]! };
}

function azdoBase(repo: CodeRepo): string {
  const { org, project, repoName } = splitAzdoProject(repo);
  return `/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoName)}`;
}

/** Load normalized PR detail metadata for Bitbucket, Azure DevOps, or Forgejo. */
export async function fetchExtendedPrDetail(repo: CodeRepo, cwd: string, number: number, deps: ExtendedProviderDeps = {}): Promise<ExtendedPrSummary> {
  if (repo.provider === "bitbucket") {
    const raw = await restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${number}`, deps);
    return {
      number,
      title: String(raw.title ?? ""),
      state: String(raw.state ?? "OPEN").toLowerCase(),
      url: String(raw.links?.html?.href ?? ""),
      baseSha: String(raw.destination?.commit?.hash ?? ""),
      headSha: String(raw.source?.commit?.hash ?? ""),
    };
  }
  if (repo.provider === "azure-devops") {
    const raw = await restJson(repo, cwd, `${azdoBase(repo)}/pullrequests/${number}?api-version=7.1`, deps);
    return {
      number,
      title: String(raw.title ?? ""),
      state: String(raw.status ?? "active").toLowerCase() === "active" ? "open" : String(raw.status ?? "closed").toLowerCase(),
      url: String(raw._links?.web?.href ?? raw.url ?? ""),
      baseSha: String(raw.lastMergeTargetCommit?.commitId ?? ""),
      headSha: String(raw.lastMergeSourceCommit?.commitId ?? ""),
    };
  }
  const raw = await restJson(repo, cwd, `/repos/${repo.project}/pulls/${number}`, deps);
  return {
    number,
    title: String(raw.title ?? ""),
    state: String(raw.state ?? "open").toLowerCase(),
    url: String(raw.html_url ?? ""),
    baseSha: String(raw.base?.sha ?? ""),
    headSha: String(raw.head?.sha ?? ""),
  };
}

/** Load a complete ReviewSnapshot for Bitbucket Cloud, Azure DevOps, or Forgejo/Gitea. */
export async function fetchExtendedPrSnapshot(repo: CodeRepo, cwd: string, number: number, deps: ExtendedProviderDeps = {}): Promise<ReviewSnapshot> {
  const detail = await fetchExtendedPrDetail(repo, cwd, number, deps);
  if (!detail.baseSha || !detail.headSha) {
    throw new Error("PR diff references are not ready; retry once the provider has prepared them");
  }

  const files: ReviewFile[] = [];
  const comments: ReviewSnapshot["comments"] = [];
  const checks: ReviewSnapshot["checks"] = [];

  if (repo.provider === "bitbucket") {
    const stat = await restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${number}/diffstat?pagelen=100`, deps);
    const values: any[] = Array.isArray(stat?.values) ? stat.values : [];
    for (const entry of values) {
      const path = entry.new?.path ?? entry.old?.path;
      if (!path) continue;
      const oldPath = entry.old?.path;
      const status = entry.status === "added" ? "A" : entry.status === "removed" ? "D" : entry.status === "renamed" ? "R" : "M";
      files.push({ path, ...(oldPath && oldPath !== path ? { oldPath } : {}), status, binary: false, before: "", after: "", lines: [] });
    }
    const cRes = await restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${number}/comments?pagelen=100`, deps);
    for (const row of Array.isArray(cRes?.values) ? cRes.values : []) {
      comments.push({ path: row.inline?.path, line: row.inline?.to ?? row.inline?.from, side: row.inline?.to ? "RIGHT" : "LEFT", body: String(row.content?.raw ?? ""), author: row.user?.nickname ?? row.user?.display_name, url: row.links?.html?.href });
    }
    const sRes = await restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${number}/statuses?pagelen=100`, deps);
    for (const row of Array.isArray(sRes?.values) ? sRes.values : []) {
      checks.push({ name: String(row.name ?? row.key ?? "check"), state: String(row.state ?? "UNKNOWN").toLowerCase() });
    }
  } else if (repo.provider === "azure-devops") {
    const base = azdoBase(repo);
    const iter = await restJson(repo, cwd, `${base}/pullrequests/${number}/iterations/1/changes?api-version=7.1`, deps);
    for (const entry of Array.isArray(iter?.changeEntries) ? iter.changeEntries : []) {
      const path = String(entry.item?.path ?? "").replace(/^\/+/, "");
      if (!path) continue;
      const changeType = String(entry.changeType ?? "edit").toLowerCase();
      const status = changeType === "add" ? "A" : changeType === "delete" ? "D" : changeType === "rename" ? "R" : "M";
      files.push({ path, status, binary: false, before: "", after: "", lines: [] });
    }
    const threads = await restJson(repo, cwd, `${base}/pullrequests/${number}/threads?api-version=7.1`, deps);
    for (const th of Array.isArray(threads?.value) ? threads.value : []) {
      const path = th.threadContext?.filePath ? String(th.threadContext.filePath).replace(/^\/+/, "") : undefined;
      const line = th.threadContext?.rightFileStart?.line ?? th.threadContext?.leftFileStart?.line;
      for (const c of Array.isArray(th.comments) ? th.comments : []) {
        if (!c.content) continue;
        comments.push({ path, line, side: th.threadContext?.rightFileStart ? "RIGHT" : "LEFT", body: String(c.content), author: c.author?.displayName });
      }
    }
    const statuses = await restJson(repo, cwd, `${base}/pullrequests/${number}/statuses?api-version=7.1`, deps);
    for (const s of Array.isArray(statuses?.value) ? statuses.value : []) {
      checks.push({ name: String(s.context?.name ?? "status"), state: String(s.state ?? "unknown").toLowerCase() });
    }
  } else {
    // Forgejo / Gitea (Gitea v1 compatible)
    const rows: any[] = await restJson(repo, cwd, `/repos/${repo.project}/pulls/${number}/files?limit=100`, deps);
    for (const entry of Array.isArray(rows) ? rows : []) {
      const path = entry.filename;
      if (!path) continue;
      const status = entry.status === "added" ? "A" : entry.status === "deleted" ? "D" : entry.status === "renamed" ? "R" : "M";
      files.push({ path, ...(entry.previous_filename && entry.previous_filename !== path ? { oldPath: entry.previous_filename } : {}), status, binary: false, before: "", after: "", lines: entry.patch ? diffLines(entry.patch) : [] });
    }
    const cRows: any[] = await restJson(repo, cwd, `/repos/${repo.project}/issues/${number}/comments?limit=100`, deps);
    for (const row of Array.isArray(cRows) ? cRows : []) {
      comments.push({ body: String(row.body ?? ""), author: row.user?.login, url: row.html_url });
    }
    const stRows: any[] = await restJson(repo, cwd, `/repos/${repo.project}/commits/${encodeURIComponent(detail.headSha)}/statuses?limit=100`, deps);
    for (const row of Array.isArray(stRows) ? stRows : []) {
      checks.push({ name: String(row.context ?? "status"), state: String(row.status ?? "unknown").toLowerCase() });
    }
  }

  return {
    id: crypto.randomUUID(),
    mode: "pr",
    cwd,
    base: detail.baseSha,
    head: detail.headSha,
    files,
    comments,
    checks,
    semantic: await semanticDiff(files.filter((f) => !f.binary)),
    pr: { provider: repo.provider, project: repo.project, number, title: detail.title, state: detail.state, url: detail.url },
  };
}

/** Publish a confirmed PR review (comment / approve / request changes) for Bitbucket, Azure DevOps, or Forgejo. */
export async function publishExtendedPrReview(
  repo: CodeRepo,
  cwd: string,
  snapshot: ReviewSnapshot,
  event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES",
  body: string,
  comments: ReviewComment[],
  deps: ExtendedProviderDeps = {},
): Promise<unknown> {
  const pr = snapshot.pr!;
  const current = await fetchExtendedPrDetail(repo, cwd, pr.number, deps);
  if (current.headSha !== snapshot.head || !["open", "opened"].includes(current.state)) {
    throw new Error("PR changed or closed; reload and confirm the review again");
  }

  const combinedBody = [
    body,
    ...comments.map((c) => `${JSON.stringify(c.path)}:${c.line} (${c.side}):\n${c.body}`),
  ].filter(Boolean).join("\n\n") || "Reviewed in Rigwell.";

  if (repo.provider === "bitbucket") {
    await restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${pr.number}/comments`, deps, { body: { content: { raw: combinedBody } } });
    if (event === "APPROVE") return restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${pr.number}/approve`, deps, { method: "POST", body: {} });
    if (event === "REQUEST_CHANGES") return restJson(repo, cwd, `/repositories/${repo.project}/pullrequests/${pr.number}/request-changes`, deps, { method: "POST", body: {} });
    return { posted: true };
  }
  if (repo.provider === "azure-devops") {
    const base = azdoBase(repo);
    return restJson(repo, cwd, `${base}/pullrequests/${pr.number}/threads?api-version=7.1`, deps, {
      body: { comments: [{ parentCommentId: 0, content: combinedBody, commentType: 1 }], status: event === "REQUEST_CHANGES" ? 1 : 2 },
    });
  }
  // Forgejo / Gitea
  return restJson(repo, cwd, `/repos/${repo.project}/pulls/${pr.number}/reviews`, deps, {
    body: {
      commit_id: snapshot.head,
      event: event === "APPROVE" ? "APPROVED" : event === "REQUEST_CHANGES" ? "REQUEST_CHANGES" : "COMMENT",
      body: combinedBody,
    },
  });
}
