// Clean-room read-only issue tracker types and secret resolution (Linear GraphQL & Jira REST v3).
import { KEYCHAIN_PREFIX, lookupCredential } from "../../storage/credentials.ts";
import { OP_PREFIX, isOnePasswordRef, lookupOnePasswordSecret } from "../../storage/onepassword.ts";

export type IssueProvider = "linear" | "jira";

export interface IssueComment {
  author: string;
  body: string;
  createdAt: string;
}

export interface IssueRecord {
  key: string;
  provider: IssueProvider;
  title: string;
  description: string;
  status: string;
  priority?: string;
  assignee?: string;
  labels: string[];
  url: string;
  comments: IssueComment[];
}

export interface ListIssuesFilter {
  /** Linear team key (e.g. "ENG") or Jira project key (e.g. "RIG"). */
  scope?: string;
  /** Optional status/state filter (e.g. "In Progress"). */
  status?: string;
  /** Optional free-text search query. */
  query?: string;
  /** Maximum results to return (default 20, capped at 50). */
  limit?: number;
}

export interface IssueTrackerAdapter {
  readonly provider: IssueProvider;
  getIssue(key: string): Promise<IssueRecord>;
  listIssues(filter?: ListIssuesFilter): Promise<IssueRecord[]>;
}

export interface LinearTrackerConfig {
  apiKey?: string;
  apiUrl?: string;
  teamKey?: string;
}

export interface JiraTrackerConfig {
  siteUrl: string;
  email?: string;
  apiToken?: string;
  projectKey?: string;
}

export interface IssueTrackersSettings {
  linear?: LinearTrackerConfig;
  jira?: JiraTrackerConfig;
  /** Default tracker when both Linear and Jira are configured. */
  defaultProvider?: IssueProvider;
}

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * Resolve an issue tracker credential from `keychain:<name>`, `op://vault/item/field`,
 * `${ENV_VAR}`, literal string, or fallback environment variable.
 */
export function resolveIssueSecret(
  raw: string | undefined,
  fallbackEnvName: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const candidate = raw?.trim() || env[fallbackEnvName]?.trim();
  if (!candidate) return undefined;

  if (candidate.startsWith(KEYCHAIN_PREFIX)) {
    const name = candidate.slice(KEYCHAIN_PREFIX.length).trim();
    return name ? lookupCredential(name) : undefined;
  }

  if (candidate.startsWith(OP_PREFIX)) {
    if (!isOnePasswordRef(candidate)) {
      throw new Error(`Invalid 1Password reference ${JSON.stringify(candidate)} (expected op://vault/item/field)`);
    }
    return lookupOnePasswordSecret(candidate);
  }

  const expanded = candidate.replace(ENV_REF, (_m, name: string) => env[name] ?? "");
  return expanded.trim() || undefined;
}

/** Redact any accidental credential tokens before surfacing an HTTP error message. */
export function redactIssueError(text: string, secrets: Array<string | undefined>): string {
  let out = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, "Basic [redacted]");
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join("[redacted]");
    }
  }
  return out.slice(0, 600);
}

/** Format an IssueRecord as compact, structured context for prompts and `rigwell exec --issue`. */
export function formatIssueContext(issue: IssueRecord): string {
  const lines: string[] = [
    `<issue provider="${issue.provider}" key="${issue.key}">`,
    `Title: ${issue.title}`,
    `Status: ${issue.status}`,
  ];
  if (issue.priority) lines.push(`Priority: ${issue.priority}`);
  if (issue.assignee) lines.push(`Assignee: ${issue.assignee}`);
  if (issue.labels.length) lines.push(`Labels: ${issue.labels.join(", ")}`);
  if (issue.url) lines.push(`URL: ${issue.url}`);
  if (issue.description.trim()) {
    lines.push("", "Description:", issue.description.trim());
  }
  if (issue.comments.length) {
    lines.push("", "Recent Comments:");
    for (const c of issue.comments.slice(0, 10)) {
      lines.push(`- ${c.author} (${c.createdAt}): ${c.body.trim()}`);
    }
  }
  lines.push("</issue>");
  return lines.join("\n");
}
