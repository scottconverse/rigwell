// Unified issue tracker factory and opt-in detection for Linear & Jira.
import { JiraIssueAdapter } from "./jira.ts";
import { LinearIssueAdapter } from "./linear.ts";
import type {
  IssueProvider,
  IssueRecord,
  IssueTrackerAdapter,
  IssueTrackersSettings,
} from "./types.ts";

export { JiraIssueAdapter, adfToPlainText } from "./jira.ts";
export { DEFAULT_LINEAR_API_URL, LinearIssueAdapter } from "./linear.ts";
export {
  formatIssueContext,
  redactIssueError,
  resolveIssueSecret,
  type IssueComment,
  type IssueProvider,
  type IssueRecord,
  type IssueTrackerAdapter,
  type IssueTrackersSettings,
  type JiraTrackerConfig,
  type LinearTrackerConfig,
  type ListIssuesFilter,
} from "./types.ts";

/** Returns true when at least one issue tracker (Linear or Jira) is configured. */
export function hasConfiguredIssueTracker(
  config: IssueTrackersSettings | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!config) return false;
  const hasLinear = Boolean(config.linear && (config.linear.apiKey || env.LINEAR_API_KEY));
  const hasJira = Boolean(
    config.jira && (config.jira.siteUrl || env.JIRA_SITE_URL) && (config.jira.apiToken || env.JIRA_API_TOKEN),
  );
  return hasLinear || hasJira;
}

/** Create the configured issue tracker adapter for an optional provider override. */
export function createIssueTracker(
  config: IssueTrackersSettings | undefined,
  opts: { provider?: IssueProvider; fetchFn?: typeof fetch; env?: Record<string, string | undefined> } = {},
): IssueTrackerAdapter {
  const env = opts.env ?? process.env;
  const hasLinear = Boolean(config?.linear && (config.linear.apiKey || env.LINEAR_API_KEY));
  const hasJira = Boolean(
    config?.jira && (config.jira.siteUrl || env.JIRA_SITE_URL) && (config.jira.apiToken || env.JIRA_API_TOKEN),
  );

  const chosen: IssueProvider | undefined =
    opts.provider ??
    config?.defaultProvider ??
    (hasLinear ? "linear" : hasJira ? "jira" : undefined);

  if (chosen === "linear") {
    if (!config?.linear && !env.LINEAR_API_KEY) {
      throw new Error("Linear issue tracker is not configured (add issueTrackers.linear in settings.json)");
    }
    return new LinearIssueAdapter(config?.linear ?? {}, { fetchFn: opts.fetchFn, env });
  }
  if (chosen === "jira") {
    if (!config?.jira?.siteUrl && !env.JIRA_SITE_URL) {
      throw new Error("Jira issue tracker is not configured (add issueTrackers.jira in settings.json)");
    }
    return new JiraIssueAdapter(
      config?.jira ?? { siteUrl: env.JIRA_SITE_URL ?? "" },
      { fetchFn: opts.fetchFn, env },
    );
  }
  throw new Error("No issue tracker configured (configure issueTrackers.linear or issueTrackers.jira in settings.json)");
}

/** Fetch an issue by key (supports optional `linear:KEY` or `jira:KEY` prefix). */
export async function fetchIssueByKey(
  rawKey: string,
  config: IssueTrackersSettings | undefined,
  opts: { provider?: IssueProvider; fetchFn?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<IssueRecord> {
  let provider = opts.provider;
  let key = rawKey.trim();
  const prefixed = /^(linear|jira):(.+)$/i.exec(key);
  if (prefixed) {
    provider = prefixed[1]!.toLowerCase() as IssueProvider;
    key = prefixed[2]!.trim();
  }
  const adapter = createIssueTracker(config, { ...opts, provider });
  return adapter.getIssue(key);
}
