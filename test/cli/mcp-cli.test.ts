import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { mcpMain } from "../../src/cli/mcp.ts";
import { rememberMcp } from "../../src/mcp/allow.ts";
import { tmpEnv, writeJson } from "../storage/helpers.ts";

function capture(cwd: string, extra?: Parameters<typeof mcpMain>[1]) {
  return async (argv: string[]) => {
    let stdout = "";
    let stderr = "";
    const code = await mcpMain(argv, {
      cwd,
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
      ...extra,
    });
    return { code, stdout, stderr };
  };
}

describe("rigwell mcp CLI", () => {
  test("list, add, and remove user and project MCP servers", async () => {
    const env = tmpEnv();
    const projectDir = path.join(env.root, "repo");
    mkdirSync(path.join(projectDir, ".git"), { recursive: true });
    const run = capture(projectDir);
    try {
      // Empty list
      const empty = await run(["list", "--json"]);
      expect(empty.code).toBe(0);
      expect(JSON.parse(empty.stdout).servers).toEqual([]);

      // Add user stdio server with --env
      const addStdio = await run([
        "add",
        "local-fs",
        "npx",
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/tmp",
        "--env",
        "DEBUG=1",
      ]);
      expect(addStdio.code).toBe(0);
      expect(existsSync(path.join(env.rigwellHome, "mcp.json"))).toBe(true);

      // Add project HTTP server with --header and --no-oauth
      const addHttp = await run([
        "add",
        "remote-api",
        "https://mcp.example.com/rpc",
        "--type",
        "sse",
        "--header",
        "X-Api-Key: secret-val",
        "--no-oauth",
        "--project",
      ]);
      expect(addHttp.code).toBe(0);
      const projFile = path.join(projectDir, ".rigwell", "mcp.json");
      expect(existsSync(projFile)).toBe(true);
      const projJson = JSON.parse(readFileSync(projFile, "utf8"));
      expect(projJson.mcpServers["remote-api"]).toEqual({
        type: "sse",
        url: "https://mcp.example.com/rpc",
        headers: { "X-Api-Key": "secret-val" },
        oauth: false,
      });

      // List both
      const listed = await run(["list", "--json"]);
      expect(listed.code).toBe(0);
      const servers = JSON.parse(listed.stdout).servers as any[];
      expect(servers).toHaveLength(2);
      const byName = Object.fromEntries(servers.map((s) => [s.name, s]));
      expect(byName["local-fs"].type).toBe("stdio");
      expect(byName["local-fs"].source).toBe("user");
      expect(byName["local-fs"].enabled).toBe(true);
      expect(byName["remote-api"].type).toBe("sse");
      expect(byName["remote-api"].source).toBe("project");
      expect(byName["remote-api"].url).toBe("https://mcp.example.com/rpc");

      // Human-readable list
      const plain = await run(["list"]);
      expect(plain.code).toBe(0);
      expect(plain.stdout).toContain("local-fs");
      expect(plain.stdout).toContain("remote-api");

      // Remove user server
      const remUser = await run(["remove", "local-fs"]);
      expect(remUser.code).toBe(0);
      expect((await run(["remove", "local-fs"])).code).toBe(1);

      // Remove project server
      const remProj = await run(["remove", "remote-api", "--project"]);
      expect(remProj.code).toBe(0);
      expect(JSON.parse((await run(["list", "--json"])).stdout).servers).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  test("auth subcommand handles status, sign-in, sign-out, and rejects stdio servers", async () => {
    const env = tmpEnv();
    let signedOut: string[] = [];
    const run = capture(env.root, {
      signIn: async (cfg) => ({
        loginId: "login-1",
        name: cfg.name,
        kind: "browser",
        state: "pending",
        url: "https://auth.example.com/authorize?client_id=test",
        expiresAt: Date.now() + 60_000,
      }),
      waitLogin: async (id) => ({
        loginId: id,
        name: "remote",
        kind: "browser",
        state: "complete",
        expiresAt: Date.now() + 60_000,
      }),
      signOut: (cfg) => {
        signedOut.push(cfg.name);
        return true;
      },
    });
    try {
      await run(["add", "remote", "https://mcp.example.com"]);
      await run(["add", "local", "node", "server.js"]);

      // List auth status
      const status = await run(["auth", "--json"]);
      expect(status.code).toBe(0);
      const rows = JSON.parse(status.stdout).servers;
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe("remote");

      // Sign in
      const signInRes = await run(["auth", "remote"]);
      expect(signInRes.code).toBe(0);
      expect(signInRes.stderr).toContain("https://auth.example.com/authorize");
      expect(signInRes.stdout).toContain('Signed in to MCP server "remote"');

      // Sign out
      const signOutRes = await run(["auth", "remote", "--sign-out"]);
      expect(signOutRes.code).toBe(0);
      expect(signedOut).toEqual(["remote"]);

      // Reject stdio
      const stdioRes = await run(["auth", "local"]);
      expect(stdioRes.code).toBe(1);
      expect(stdioRes.stderr).toContain("stdio");
    } finally {
      env.cleanup();
    }
  });

  test("permissions list, revoke tool, revoke server, and clear preserve other settings", async () => {
    const env = tmpEnv();
    const run = capture(env.root);
    try {
      writeJson(path.join(env.rigwellHome, "settings.json"), {
        diffMode: "unified",
      });
      rememberMcp("server", { server: "github", llmName: "github__list_issues" });
      rememberMcp("tool", { server: "github", llmName: "github__create_issue" }, "high");
      rememberMcp("tool", { server: "slack", llmName: "slack__post_message" }, "medium");

      const list1 = await run(["permissions", "list", "--json"]);
      expect(list1.code).toBe(0);
      const p1 = JSON.parse(list1.stdout);
      expect(p1.servers).toEqual(["github"]);
      expect(p1.tools).toEqual({
        github__create_issue: "high",
        slack__post_message: "medium",
      });

      // Revoke single tool
      const revTool = await run(["permissions", "revoke", "slack", "post_message"]);
      expect(revTool.code).toBe(0);
      const p2 = JSON.parse((await run(["permissions", "list", "--json"])).stdout);
      expect(p2.tools).toEqual({ github__create_issue: "high" });

      // Revoke entire server (removes both server entry and server's tools)
      const revSrv = await run(["permissions", "revoke", "github"]);
      expect(revSrv.code).toBe(0);
      const p3 = JSON.parse((await run(["permissions", "list", "--json"])).stdout);
      expect(p3.servers).toEqual([]);
      expect(p3.tools).toEqual({});

      // Re-add and clear
      rememberMcp("server", { server: "jira", llmName: "jira__get_issue" });
      const cleared = await run(["permissions", "clear"]);
      expect(cleared.code).toBe(0);
      const p4 = JSON.parse((await run(["permissions", "list", "--json"])).stdout);
      expect(p4.servers).toEqual([]);
      expect(p4.tools).toEqual({});

      // Preserves unrelated settings
      const settings = JSON.parse(readFileSync(path.join(env.rigwellHome, "settings.json"), "utf8"));
      expect(settings.diffMode).toBe("unified");
    } finally {
      env.cleanup();
    }
  });
});
