import { afterAll, describe, expect, test } from "bun:test";
import { codeRepo, type CodeRepo } from "../../src/worktree/pr.ts";
import { fetchExtendedPrSnapshot, publishExtendedPrReview } from "../../src/review/providers-extended.ts";

const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterAll(() => servers.forEach((s) => s.stop(true)));

function startMockServer(handler: (req: Request, url: URL) => Response | Promise<Response>) {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => handler(req, new URL(req.url)) });
  servers.push(s);
  return `http://127.0.0.1:${s.port}`;
}

describe("codeRepo multi-host remote parsing", () => {
  test("parses GitHub, GitLab, Bitbucket, Azure DevOps, and Forgejo remotes", () => {
    expect(codeRepo("https://github.com/scottconverse/rigwell.git")).toEqual({ provider: "github", project: "scottconverse/rigwell", host: "github.com" });
    expect(codeRepo("git@gitlab.com:acme/group/app.git")).toEqual({ provider: "gitlab", project: "acme/group/app", host: "gitlab.com" });
    expect(codeRepo("git@bitbucket.org:team/service.git")).toEqual({ provider: "bitbucket", project: "team/service", host: "bitbucket.org" });
    expect(codeRepo("https://dev.azure.com/myorg/myproj/_git/myrepo")).toEqual({
      provider: "azure-devops",
      project: "myorg/myproj/myrepo",
      host: "dev.azure.com",
      org: "myorg",
      repoName: "myrepo",
    });
    expect(codeRepo("ssh://git@ssh.dev.azure.com/v3/myorg/myproj/myrepo")).toEqual({
      provider: "azure-devops",
      project: "myorg/myproj/myrepo",
      host: "dev.azure.com",
      org: "myorg",
      repoName: "myrepo",
    });
    expect(codeRepo("https://codeberg.org/alice/demo.git")).toEqual({ provider: "forgejo", project: "alice/demo", host: "codeberg.org" });
    expect(codeRepo("https://forgejo.example.com/bob/tool.git")).toEqual({ provider: "forgejo", project: "bob/tool", host: "forgejo.example.com" });
  });
});

describe("clean-room extended PR review adapters", () => {
  test("Bitbucket Cloud: loads snapshot and publishes approved review", async () => {
    const posted: string[] = [];
    const root = startMockServer(async (req, url) => {
      expect(req.headers.get("authorization")).toBe("Bearer bb-secret");
      if (req.method === "GET" && url.pathname === "/repositories/team/app/pullrequests/7") {
        return Response.json({
          title: "Fix cache",
          state: "OPEN",
          links: { html: { href: "https://bitbucket.org/team/app/pull-requests/7" } },
          destination: { commit: { hash: "base111" } },
          source: { commit: { hash: "head222" } },
        });
      }
      if (url.pathname.endsWith("/diffstat")) {
        return Response.json({ values: [{ status: "modified", new: { path: "src/cache.ts" }, old: { path: "src/cache.ts" } }] });
      }
      if (req.method === "GET" && url.pathname.endsWith("/comments")) {
        return Response.json({ values: [{ content: { raw: "Nice fix" }, user: { nickname: "alice" }, inline: { path: "src/cache.ts", to: 12 } }] });
      }
      if (url.pathname.endsWith("/statuses")) {
        return Response.json({ values: [{ name: "CI", state: "SUCCESSFUL" }] });
      }
      if (req.method === "POST") {
        posted.push(url.pathname);
        return Response.json({ ok: true });
      }
      return new Response("Not found", { status: 404 });
    });

    const repo: CodeRepo = { provider: "bitbucket", project: "team/app", host: "bitbucket.org" };
    const deps = { apiRoot: () => root, token: () => "bb-secret" };
    const snap = await fetchExtendedPrSnapshot(repo, process.cwd(), 7, deps);
    expect(snap.pr?.provider).toBe("bitbucket");
    expect(snap.files.map((f) => f.path)).toEqual(["src/cache.ts"]);
    expect(snap.comments[0]?.body).toBe("Nice fix");
    expect(snap.checks[0]).toEqual({ name: "CI", state: "successful" });

    await publishExtendedPrReview(repo, process.cwd(), snap, "APPROVE", "LGTM", [], deps);
    expect(posted).toEqual([
      "/repositories/team/app/pullrequests/7/comments",
      "/repositories/team/app/pullrequests/7/approve",
    ]);
  });

  test("Azure DevOps: uses Basic PAT auth, loads snapshot, and posts thread", async () => {
    let postedBody: any = null;
    const expectedAuth = `Basic ${Buffer.from(":azdo-pat").toString("base64")}`;
    const root = startMockServer(async (req, url) => {
      expect(req.headers.get("authorization")).toBe(expectedAuth);
      if (req.method === "GET" && url.pathname === "/org/proj/_apis/git/repositories/repo/pullrequests/42") {
        return Response.json({
          title: "Add health endpoint",
          status: "active",
          _links: { web: { href: "https://dev.azure.com/org/proj/_git/repo/pullrequest/42" } },
          lastMergeTargetCommit: { commitId: "aaa" },
          lastMergeSourceCommit: { commitId: "bbb" },
        });
      }
      if (url.pathname.endsWith("/iterations/1/changes")) {
        return Response.json({ changeEntries: [{ changeType: "add", item: { path: "/src/health.ts" } }] });
      }
      if (req.method === "GET" && url.pathname.endsWith("/threads")) {
        return Response.json({ value: [{ threadContext: { filePath: "/src/health.ts", rightFileStart: { line: 4 } }, comments: [{ content: "Check status code", author: { displayName: "Bob" } }] }] });
      }
      if (url.pathname.endsWith("/statuses")) {
        return Response.json({ value: [{ context: { name: "Build" }, state: "succeeded" }] });
      }
      if (req.method === "POST" && url.pathname.endsWith("/threads")) {
        postedBody = await req.json();
        return Response.json({ id: 99 });
      }
      return new Response("Not found", { status: 404 });
    });

    const repo: CodeRepo = { provider: "azure-devops", project: "org/proj/repo", host: "dev.azure.com", org: "org", repoName: "repo" };
    const deps = { apiRoot: () => root, token: () => "azdo-pat" };
    const snap = await fetchExtendedPrSnapshot(repo, process.cwd(), 42, deps);
    expect(snap.pr?.provider).toBe("azure-devops");
    expect(snap.files[0]?.path).toBe("src/health.ts");
    expect(snap.comments[0]?.body).toBe("Check status code");
    expect(snap.checks[0]).toEqual({ name: "Build", state: "succeeded" });

    await publishExtendedPrReview(repo, process.cwd(), snap, "COMMENT", "Looks good", [], deps);
    expect(postedBody?.comments?.[0]?.content).toBe("Looks good");
  });

  test("Forgejo: parses patches, loads checks, and rejects stale head on publish", async () => {
    let headSha = "h1";
    const root = startMockServer(async (req, url) => {
      expect(req.headers.get("authorization")).toBe("token fg-tok");
      if (url.pathname === "/repos/alice/demo/pulls/3") {
        return Response.json({ title: "Refactor", state: "open", html_url: "https://codeberg.org/alice/demo/pulls/3", base: { sha: "b1" }, head: { sha: headSha } });
      }
      if (url.pathname === "/repos/alice/demo/pulls/3/files") {
        return Response.json([{ filename: "src/index.ts", status: "modified", patch: "@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;\n" }]);
      }
      if (url.pathname === "/repos/alice/demo/issues/3/comments") {
        return Response.json([{ body: "Ping", user: { login: "alice" } }]);
      }
      if (url.pathname === "/repos/alice/demo/commits/h1/statuses") {
        return Response.json([{ context: "ci/test", status: "success" }]);
      }
      return new Response("Not found", { status: 404 });
    });

    const repo: CodeRepo = { provider: "forgejo", project: "alice/demo", host: "codeberg.org" };
    const deps = { apiRoot: () => root, token: () => "fg-tok" };
    const snap = await fetchExtendedPrSnapshot(repo, process.cwd(), 3, deps);
    expect(snap.pr?.provider).toBe("forgejo");
    expect(snap.files[0]?.lines.some((l) => l.kind === "added" && l.text === "const b = 2;")).toBe(true);
    expect(snap.checks[0]).toEqual({ name: "ci/test", state: "success" });

    // Simulate PR head moving before publish -> must refuse stale review
    headSha = "h2-moved";
    await expect(publishExtendedPrReview(repo, process.cwd(), snap, "APPROVE", "Ship", [], deps)).rejects.toThrow(/changed or closed/i);
  });
});
