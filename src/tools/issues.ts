// Read-only GetIssue and ListIssues tools backed by configured Linear or Jira adapters.
import type { Tool } from "../core/types.ts";
import {
  createIssueTracker,
  fetchIssueByKey,
  formatIssueContext,
  type IssueProvider,
  type IssueTrackersSettings,
} from "../connectors/issues/index.ts";
import { loadSettings } from "../storage/settings.ts";
import { fail, intArg, strArg } from "./util.ts";

export interface IssueToolOptions {
  /** Optional explicit config override (primarily for tests). */
  config?: IssueTrackersSettings;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
}

function parseProvider(raw: unknown): IssueProvider | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === "linear" || raw === "jira") return raw;
  throw new Error(`provider must be "linear" or "jira" (got ${JSON.stringify(raw)})`);
}

/** Read-only tool to fetch a single Linear or Jira issue by key (e.g. ENG-123 or linear:ENG-123). */
export function createGetIssueTool(opts: IssueToolOptions = {}): Tool {
  return {
    name: "GetIssue",
    category: "read",
    description:
      "Fetch a single issue (title, status, description, labels, comments) from the configured Linear or Jira tracker. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Issue key such as ENG-123, PROJ-42, or prefixed linear:ENG-123 / jira:PROJ-42." },
        provider: { type: "string", enum: ["linear", "jira"], description: "Optional tracker override when both Linear and Jira are configured." },
      },
      required: ["key"],
    },
    async run(input, ctx) {
      const key = strArg(input, "key");
      if (!key?.trim()) return fail("key is required (for example: ENG-123)");
      try {
        const provider = parseProvider(input.provider);
        const config = opts.config ?? loadSettings({ cwd: ctx.cwd }).settings.issueTrackers;
        const issue = await fetchIssueByKey(key, config, {
          provider,
          fetchFn: opts.fetchFn,
          env: opts.env,
        });
        return { content: formatIssueContext(issue) };
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  };
}

/** Read-only tool to list/search issues from the configured Linear or Jira tracker. */
export function createListIssuesTool(opts: IssueToolOptions = {}): Tool {
  return {
    name: "ListIssues",
    category: "read",
    description:
      "List or search recent issues from the configured Linear or Jira tracker. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["linear", "jira"], description: "Optional tracker override when both Linear and Jira are configured." },
        scope: { type: "string", description: "Linear team key (e.g. ENG) or Jira project key (e.g. RIG)." },
        status: { type: "string", description: "Optional status/state name filter (e.g. In Progress)." },
        query: { type: "string", description: "Optional title/summary search text." },
        limit: { type: "integer", description: "Max issues to return (1-50, default 20)." },
      },
    },
    async run(input, ctx) {
      try {
        const provider = parseProvider(input.provider);
        const scope = strArg(input, "scope");
        const status = strArg(input, "status");
        const query = strArg(input, "query");
        const limit = intArg(input, "limit");
        const config = opts.config ?? loadSettings({ cwd: ctx.cwd }).settings.issueTrackers;
        const adapter = createIssueTracker(config, {
          provider,
          fetchFn: opts.fetchFn,
          env: opts.env,
        });
        const issues = await adapter.listIssues({
          ...(scope ? { scope } : {}),
          ...(status ? { status } : {}),
          ...(query ? { query } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        if (issues.length === 0) {
          return { content: `No matching ${adapter.provider} issues found.` };
        }
        const lines = issues.map(
          (i) => `- ${i.key} [${i.status}]${i.priority ? ` (${i.priority})` : ""}: ${i.title}${i.url ? ` — ${i.url}` : ""}`,
        );
        return { content: lines.join("\n") };
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  };
}
