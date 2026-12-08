// Clean-room Linear GraphQL read-only issue adapter (api.linear.app/graphql).
import {
  redactIssueError,
  resolveIssueSecret,
  type IssueComment,
  type IssueRecord,
  type IssueTrackerAdapter,
  type LinearTrackerConfig,
  type ListIssuesFilter,
} from "./types.ts";

export const DEFAULT_LINEAR_API_URL = "https://api.linear.app/graphql";

const GET_ISSUE_BY_TEAM_NUMBER = `
query RigwellGetIssue($teamKey: String!, $number: Float!) {
  issues(filter: { team: { key: { eq: $teamKey } }, number: { eq: $number } }, first: 1) {
    nodes {
      identifier
      title
      description
      url
      priorityLabel
      state { name }
      assignee { name }
      labels { nodes { name } }
      comments(first: 10) {
        nodes {
          body
          createdAt
          user { name }
        }
      }
    }
  }
}`;

const LIST_ISSUES_QUERY = `
query RigwellListIssues($first: Int!, $filter: IssueFilter) {
  issues(first: $first, filter: $filter, orderBy: updatedAt) {
    nodes {
      identifier
      title
      description
      url
      priorityLabel
      state { name }
      assignee { name }
      labels { nodes { name } }
    }
  }
}`;

function parseLinearKey(key: string): { teamKey: string; number: number } {
  const m = /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/.exec(key.trim());
  if (!m) {
    throw new Error(`Invalid Linear issue key ${JSON.stringify(key)} (expected TEAM-123)`);
  }
  return { teamKey: m[1]!.toUpperCase(), number: Number(m[2]) };
}

function mapLinearNode(node: any): IssueRecord {
  const comments: IssueComment[] = Array.isArray(node?.comments?.nodes)
    ? node.comments.nodes.map((c: any) => ({
        author: String(c?.user?.name ?? "Unknown"),
        body: String(c?.body ?? ""),
        createdAt: String(c?.createdAt ?? ""),
      }))
    : [];
  const labels: string[] = Array.isArray(node?.labels?.nodes)
    ? node.labels.nodes.map((l: any) => String(l?.name ?? "")).filter(Boolean)
    : [];
  return {
    key: String(node?.identifier ?? ""),
    provider: "linear",
    title: String(node?.title ?? ""),
    description: String(node?.description ?? ""),
    status: String(node?.state?.name ?? "Unknown"),
    ...(node?.priorityLabel ? { priority: String(node.priorityLabel) } : {}),
    ...(node?.assignee?.name ? { assignee: String(node.assignee.name) } : {}),
    labels,
    url: String(node?.url ?? ""),
    comments,
  };
}

export class LinearIssueAdapter implements IssueTrackerAdapter {
  readonly provider = "linear" as const;
  private readonly apiUrl: string;
  private readonly defaultTeamKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly config: LinearTrackerConfig;
  private readonly env: Record<string, string | undefined>;

  constructor(
    config: LinearTrackerConfig,
    opts: { fetchFn?: typeof fetch; env?: Record<string, string | undefined> } = {},
  ) {
    this.config = config;
    this.apiUrl = (config.apiUrl?.trim() || DEFAULT_LINEAR_API_URL).replace(/\/+$/, "");
    this.defaultTeamKey = config.teamKey?.trim() || undefined;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.env = opts.env ?? process.env;
  }

  private async graphql<T = any>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = resolveIssueSecret(this.config.apiKey, "LINEAR_API_KEY", this.env);
    if (!token) {
      throw new Error("Linear API key is not configured (set issueTrackers.linear.apiKey or LINEAR_API_KEY)");
    }

    const res = await this.fetchFn(this.apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: token,
      },
      body: JSON.stringify({ query, variables }),
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`Linear API error (${res.status}): ${redactIssueError(rawText, [token])}`);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error("Linear API returned invalid JSON");
    }
    if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
      const msg = parsed.errors.map((e: any) => e?.message ?? String(e)).join("; ");
      throw new Error(`Linear GraphQL error: ${redactIssueError(msg, [token])}`);
    }
    return parsed?.data as T;
  }

  async getIssue(key: string): Promise<IssueRecord> {
    const { teamKey, number } = parseLinearKey(key);
    const data = await this.graphql<{ issues?: { nodes?: any[] } }>(GET_ISSUE_BY_TEAM_NUMBER, {
      teamKey,
      number,
    });
    const node = data?.issues?.nodes?.[0];
    if (!node) {
      throw new Error(`Linear issue not found: ${teamKey}-${number}`);
    }
    return mapLinearNode(node);
  }

  async listIssues(filter: ListIssuesFilter = {}): Promise<IssueRecord[]> {
    const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 20)), 50);
    const gqlFilter: Record<string, unknown> = {};
    const team = filter.scope?.trim() || this.defaultTeamKey;
    if (team) gqlFilter.team = { key: { eq: team.toUpperCase() } };
    if (filter.status?.trim()) gqlFilter.state = { name: { eqIgnoreCase: filter.status.trim() } };
    if (filter.query?.trim()) gqlFilter.title = { containsIgnoreCase: filter.query.trim() };

    const data = await this.graphql<{ issues?: { nodes?: any[] } }>(LIST_ISSUES_QUERY, {
      first: limit,
      filter: Object.keys(gqlFilter).length > 0 ? gqlFilter : undefined,
    });
    const nodes = Array.isArray(data?.issues?.nodes) ? data.issues.nodes : [];
    return nodes.map(mapLinearNode);
  }
}
