// Clean-room Jira Cloud REST v3 read-only issue adapter (<site>.atlassian.net/rest/api/3).
import {
  redactIssueError,
  resolveIssueSecret,
  type IssueComment,
  type IssueRecord,
  type IssueTrackerAdapter,
  type JiraTrackerConfig,
  type ListIssuesFilter,
} from "./types.ts";

/** Recursively extract readable plain text from an Atlassian Document Format (ADF) node or string. */
export function adfToPlainText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === "string") return obj.text;
  if (obj.type === "hardBreak") return "\n";
  const content = Array.isArray(obj.content) ? obj.content : [];
  const parts = content.map(adfToPlainText).filter(Boolean);
  const blockTypes = new Set(["paragraph", "heading", "bulletList", "orderedList", "listItem", "codeBlock", "blockquote", "doc"]);
  const sep = blockTypes.has(String(obj.type ?? "")) ? "\n" : "";
  return parts.join(sep);
}

function escapeJqlString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function mapJiraIssue(raw: any, siteUrl: string): IssueRecord {
  const fields = (raw?.fields ?? {}) as Record<string, any>;
  const key = String(raw?.key ?? "");
  const rawComments = Array.isArray(fields?.comment?.comments) ? fields.comment.comments : [];
  const comments: IssueComment[] = rawComments.slice(-10).map((c: any) => ({
    author: String(c?.author?.displayName ?? c?.author?.emailAddress ?? "Unknown"),
    body: adfToPlainText(c?.body).trim(),
    createdAt: String(c?.created ?? ""),
  }));
  const labels = Array.isArray(fields?.labels)
    ? fields.labels.map((l: unknown) => String(l)).filter(Boolean)
    : [];

  return {
    key,
    provider: "jira",
    title: String(fields?.summary ?? ""),
    description: adfToPlainText(fields?.description).trim(),
    status: String(fields?.status?.name ?? "Unknown"),
    ...(fields?.priority?.name ? { priority: String(fields.priority.name) } : {}),
    ...(fields?.assignee?.displayName ? { assignee: String(fields.assignee.displayName) } : {}),
    labels,
    url: key ? `${siteUrl}/browse/${encodeURIComponent(key)}` : siteUrl,
    comments,
  };
}

export class JiraIssueAdapter implements IssueTrackerAdapter {
  readonly provider = "jira" as const;
  private readonly siteUrl: string;
  private readonly defaultProjectKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly config: JiraTrackerConfig;
  private readonly env: Record<string, string | undefined>;

  constructor(
    config: JiraTrackerConfig,
    opts: { fetchFn?: typeof fetch; env?: Record<string, string | undefined> } = {},
  ) {
    const rawSite = config.siteUrl?.trim() || opts.env?.JIRA_SITE_URL?.trim() || "";
    if (!rawSite || !/^https?:\/\/\S+$/i.test(rawSite)) {
      throw new Error("Jira siteUrl must be a valid http(s) URL (for example: https://acme.atlassian.net)");
    }
    this.config = config;
    this.siteUrl = rawSite.replace(/\/+$/, "");
    this.defaultProjectKey = config.projectKey?.trim() || undefined;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.env = opts.env ?? process.env;
  }

  private authHeaders(): { headers: Record<string, string>; secrets: Array<string | undefined> } {
    const token = resolveIssueSecret(this.config.apiToken, "JIRA_API_TOKEN", this.env);
    if (!token) {
      throw new Error("Jira API token is not configured (set issueTrackers.jira.apiToken or JIRA_API_TOKEN)");
    }
    const email = this.config.email?.trim() || this.env.JIRA_EMAIL?.trim();
    const auth = email
      ? `Basic ${Buffer.from(`${email}:${token}`, "utf8").toString("base64")}`
      : `Bearer ${token}`;
    return {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: auth,
      },
      secrets: [token],
    };
  }

  private async requestJson<T = any>(apiPath: string): Promise<T> {
    const { headers, secrets } = this.authHeaders();
    const url = `${this.siteUrl}${apiPath}`;
    const res = await this.fetchFn(url, { method: "GET", headers });
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`Jira API error (${res.status}): ${redactIssueError(rawText, secrets)}`);
    }
    try {
      return JSON.parse(rawText) as T;
    } catch {
      throw new Error("Jira API returned invalid JSON");
    }
  }

  async getIssue(key: string): Promise<IssueRecord> {
    const trimmed = key.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(trimmed)) {
      throw new Error(`Invalid Jira issue key ${JSON.stringify(key)} (expected PROJ-123)`);
    }
    const fields = "summary,description,status,priority,assignee,labels,comment";
    const raw = await this.requestJson(
      `/rest/api/3/issue/${encodeURIComponent(trimmed)}?fields=${encodeURIComponent(fields)}`,
    );
    return mapJiraIssue(raw, this.siteUrl);
  }

  async listIssues(filter: ListIssuesFilter = {}): Promise<IssueRecord[]> {
    const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 20)), 50);
    const clauses: string[] = [];
    const project = filter.scope?.trim() || this.defaultProjectKey;
    if (project) clauses.push(`project = "${escapeJqlString(project.toUpperCase())}"`);
    if (filter.status?.trim()) clauses.push(`status = "${escapeJqlString(filter.status.trim())}"`);
    if (filter.query?.trim()) clauses.push(`summary ~ "${escapeJqlString(filter.query.trim())}"`);
    const jql = (clauses.length ? `${clauses.join(" AND ")} ` : "") + "ORDER BY updated DESC";
    const fields = "summary,description,status,priority,assignee,labels";
    const data = await this.requestJson<{ issues?: any[] }>(
      `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=${encodeURIComponent(fields)}`,
    );
    const issues = Array.isArray(data?.issues) ? data.issues : [];
    return issues.map((item) => mapJiraIssue(item, this.siteUrl));
  }
}
