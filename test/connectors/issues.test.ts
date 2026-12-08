import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolvePrompt } from "../../src/cli/exec-modes.ts";
import {
  JiraIssueAdapter,
  LinearIssueAdapter,
  adfToPlainText,
  fetchIssueByKey,
  hasConfiguredIssueTracker,
} from "../../src/connectors/issues/index.ts";
import { createGetIssueTool, createListIssuesTool } from "../../src/tools/issues.ts";
import { toolsForSession } from "../../src/tools/registry.ts";

const cleanupDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Linear GraphQL issue adapter", () => {
  test("fetches single issue, lists issues, and redacts secret tokens on API error", async () => {
    const secret = "lin_api_super_secret_token_999";
    let lastAuth = "";
    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      port: 0,
      async fetch(req): Promise<Response> {
        lastAuth = req.headers.get("authorization") ?? "";
        const body = (await req.json()) as { query: string; variables?: Record<string, any> };
        if (body.variables?.number === 999) {
          return new Response(`Unauthorized token ${secret}`, { status: 401 });
        }
        if (body.query.includes("RigwellGetIssue")) {
          return Response.json({
            data: {
              issues: {
                nodes: [
                  {
                    identifier: "ENG-42",
                    title: "Add clean-room issue context loader",
                    description: "Load issue details before running exec.",
                    url: "https://linear.app/acme/issue/ENG-42",
                    priorityLabel: "High",
                    state: { name: "In Progress" },
                    assignee: { name: "Scott" },
                    labels: { nodes: [{ name: "cli" }, { name: "v0.8.1" }] },
                    comments: {
                      nodes: [
                        { body: "Keep it read-only.", createdAt: "2026-12-07T10:00:00Z", user: { name: "Alice" } },
                      ],
                    },
                  },
                ],
              },
            },
          });
        }
        return Response.json({
          data: {
            issues: {
              nodes: [
                {
                  identifier: "ENG-42",
                  title: "Add clean-room issue context loader",
                  description: "",
                  url: "https://linear.app/acme/issue/ENG-42",
                  priorityLabel: "High",
                  state: { name: "In Progress" },
                  labels: { nodes: [] },
                },
              ],
            },
          },
        });
      },
    });

    try {
      const adapter = new LinearIssueAdapter({
        apiUrl: `http://127.0.0.1:${server.port}/graphql`,
        apiKey: "${TEST_LINEAR_KEY}",
        teamKey: "ENG",
      }, { env: { TEST_LINEAR_KEY: secret } });

      const issue = await adapter.getIssue("ENG-42");
      expect(lastAuth).toBe(secret);
      expect(issue.provider).toBe("linear");
      expect(issue.key).toBe("ENG-42");
      expect(issue.title).toBe("Add clean-room issue context loader");
      expect(issue.labels).toEqual(["cli", "v0.8.1"]);
      expect(issue.comments).toHaveLength(1);
      expect(issue.comments[0]!.author).toBe("Alice");

      const list = await adapter.listIssues({ status: "In Progress", query: "issue" });
      expect(list).toHaveLength(1);
      expect(list[0]!.key).toBe("ENG-42");

      // Error redacts token
      let errMsg = "";
      try {
        await adapter.getIssue("ENG-999");
      } catch (e) {
        errMsg = (e as Error).message;
      }
      expect(errMsg).toContain("401");
      expect(errMsg).not.toContain(secret);
      expect(errMsg).toContain("[redacted]");
    } finally {
      server.stop(true);
    }
  });
});

describe("Jira REST v3 issue adapter", () => {
  test("fetches issue with ADF description/comments, lists issues, and sends Basic auth", async () => {
    const token = "ATATT3x_jira_secret_token_888";
    let lastAuth = "";
    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      port: 0,
      fetch(req): Response {
        lastAuth = req.headers.get("authorization") ?? "";
        const u = new URL(req.url);
        if (u.pathname === "/rest/api/3/issue/RIG-7") {
          return Response.json({
            key: "RIG-7",
            fields: {
              summary: "Support Jira ADF descriptions",
              status: { name: "To Do" },
              priority: { name: "Medium" },
              assignee: { displayName: "Scott Converse" },
              labels: ["connectors"],
              description: {
                type: "doc",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: "First line." }] },
                  { type: "paragraph", content: [{ type: "text", text: "Second line." }] },
                ],
              },
              comment: {
                comments: [
                  {
                    author: { displayName: "Bob" },
                    created: "2026-12-07T12:00:00Z",
                    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Looks good." }] }] },
                  },
                ],
              },
            },
          });
        }
        if (u.pathname === "/rest/api/3/search/jql") {
          return Response.json({
            issues: [
              {
                key: "RIG-7",
                fields: { summary: "Support Jira ADF descriptions", status: { name: "To Do" }, labels: [] },
              },
            ],
          });
        }
        return new Response(`Bad token ${token}`, { status: 403 });
      },
    });

    try {
      const siteUrl = `http://127.0.0.1:${server.port}`;
      const adapter = new JiraIssueAdapter({
        siteUrl,
        email: "scott@example.com",
        apiToken: token,
        projectKey: "RIG",
      });

      const issue = await adapter.getIssue("RIG-7");
      expect(lastAuth).toBe(`Basic ${Buffer.from(`scott@example.com:${token}`).toString("base64")}`);
      expect(issue.provider).toBe("jira");
      expect(issue.key).toBe("RIG-7");
      expect(issue.description).toBe("First line.\nSecond line.");
      expect(issue.comments[0]?.body).toBe("Looks good.");
      expect(issue.url).toBe(`${siteUrl}/browse/RIG-7`);

      const list = await adapter.listIssues({ query: "ADF" });
      expect(list).toHaveLength(1);
      expect(list[0]!.key).toBe("RIG-7");

      // Prefixed key resolution
      const viaHelper = await fetchIssueByKey("jira:RIG-7", {
        jira: { siteUrl, email: "scott@example.com", apiToken: token },
      });
      expect(viaHelper.key).toBe("RIG-7");

      // ADF helper sanity
      expect(adfToPlainText("plain")).toBe("plain");
    } finally {
      server.stop(true);
    }
  });
});

describe("Opt-in GetIssue/ListIssues tools and exec --issue prompt loader", () => {
  test("tools are opt-in in toolsForSession and execute cleanly against configured tracker", async () => {
    const defaultNames = toolsForSession({ autonomy: "off", skipPermissions: false }).map((t) => t.name);
    expect(defaultNames).not.toContain("GetIssue");
    expect(defaultNames).not.toContain("ListIssues");

    const optInNames = toolsForSession({ autonomy: "off", skipPermissions: false, includeIssueTools: true }).map((t) => t.name);
    expect(optInNames).toContain("GetIssue");
    expect(optInNames).toContain("ListIssues");
    expect(hasConfiguredIssueTracker(undefined)).toBe(false);
    expect(hasConfiguredIssueTracker({ linear: { apiKey: "lin_test" } })).toBe(true);

    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      port: 0,
      fetch(): Response {
        return Response.json({
          data: {
            issues: {
              nodes: [
                {
                  identifier: "ENG-10",
                  title: "Wire exec --issue flag",
                  description: "Prepend issue XML block to prompt.",
                  url: "https://linear.app/acme/issue/ENG-10",
                  state: { name: "Todo" },
                  labels: { nodes: [] },
                  comments: { nodes: [] },
                },
              ],
            },
          },
        });
      },
    });

    try {
      const config = { linear: { apiUrl: `http://127.0.0.1:${server.port}/graphql`, apiKey: "lin_ok" } };
      const getTool = createGetIssueTool({ config });
      const listTool = createListIssuesTool({ config });
      const dir = tempDir("rigwell-issue-tool-");
      const ctx = { cwd: dir, sessionId: "s1", readFiles: new Map(), signal: new AbortController().signal };

      const got = await getTool.run({ key: "ENG-10" }, ctx);
      expect(got.isError).toBeFalsy();
      expect(got.content).toContain('<issue provider="linear" key="ENG-10">');
      expect(got.content).toContain("Wire exec --issue flag");

      const listed = await listTool.run({ scope: "ENG" }, ctx);
      expect(listed.isError).toBeFalsy();
      expect(listed.content).toContain("ENG-10 [Todo]: Wire exec --issue flag");

      // exec --issue integration via resolvePrompt
      const settingsFile = path.join(dir, "runtime-settings.json");
      writeFileSync(settingsFile, JSON.stringify({ issueTrackers: config }), "utf8");
      const combined = await resolvePrompt({
        cwd: dir,
        settings: settingsFile,
        issue: "linear:ENG-10",
        prompt: "Implement this cleanly.",
        stdinIsTTY: true,
      });
      expect(combined).toContain('<issue provider="linear" key="ENG-10">');
      expect(combined).toContain("Implement this cleanly.");
    } finally {
      server.stop(true);
    }
  });
});
