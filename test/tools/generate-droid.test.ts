import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { decide } from "../../src/permissions/gate.ts";
import { DEFAULT_COMMAND_LISTS } from "../../src/permissions/lists.ts";
import { loadAgents } from "../../src/subagents/agents.ts";
import { createGenerateDroidTool } from "../../src/tools/generate-droid.ts";
import { toolsForSession } from "../../src/tools/registry.ts";
import { makeCtx, tmpDir } from "./helpers.ts";

const savedRigwellHome = process.env.RIGWELL_HOME;

afterEach(() => {
  if (savedRigwellHome === undefined) delete process.env.RIGWELL_HOME;
  else process.env.RIGWELL_HOME = savedRigwellHome;
});

describe("GenerateDroid", () => {
  const tool = createGenerateDroidTool();

  test("writes project agent file parsed cleanly by loadAgents", async () => {
    const home = tmpDir();
    const project = tmpDir();
    process.env.RIGWELL_HOME = home;

    const res = await tool.run(
      {
        name: "security-auditor",
        description: "Audits auth & crypto: flags vulnerabilities",
        prompt: "You are a strict security auditor.\n\nReport findings with file paths.",
        model: "claude-sonnet-4-5",
        reasoningEffort: "high",
        tools: ["Read", "Grep", "Glob"],
        mcpServers: ["github"],
      },
      makeCtx(project),
    );

    expect(res.isError).toBeFalsy();
    const expectedPath = path.join(project, ".rigwell", "agents", "security-auditor.md");
    expect(fs.existsSync(expectedPath)).toBe(true);
    expect((res.data as any).filePath).toBe(expectedPath);

    const { agents } = loadAgents({ cwd: project, homeDir: home });
    const found = agents.find((a) => a.name === "security-auditor");
    expect(found).toBeDefined();
    expect(found!.location).toBe("project");
    expect(found!.description).toBe("Audits auth & crypto: flags vulnerabilities");
    expect(found!.model).toBe("claude-sonnet-4-5");
    expect(found!.reasoningEffort).toBe("high");
    expect(found!.tools).toEqual(["Read", "Grep", "Glob"]);
    expect(found!.mcpServers).toEqual(["github"]);
    expect(found!.systemPrompt).toBe("You are a strict security auditor.\n\nReport findings with file paths.");
  });

  test("writes user-scoped agent file under rigwellHome/agents", async () => {
    const home = tmpDir();
    const project = tmpDir();
    process.env.RIGWELL_HOME = home;

    const res = await tool.run(
      {
        name: "docs-writer",
        description: "Writes crisp API documentation",
        prompt: "Write concise docs.",
        scope: "user",
      },
      makeCtx(project),
    );
    expect(res.isError).toBeFalsy();
    const expectedPath = path.join(home, "agents", "docs-writer.md");
    expect(fs.existsSync(expectedPath)).toBe(true);

    const { agents } = loadAgents({ cwd: project, homeDir: home });
    const found = agents.find((a) => a.name === "docs-writer");
    expect(found).toBeDefined();
    expect(found!.location).toBe("personal");
    expect(found!.model).toBe("inherit");
  });

  test("validates kebab-case name and respects overwrite flag", async () => {
    const project = tmpDir();
    const bad = await tool.run({ name: "Bad_Name", description: "desc", prompt: "body" }, makeCtx(project));
    expect(bad.isError).toBe(true);
    expect(bad.content).toContain("Invalid name");

    const first = await tool.run({ name: "code-reviewer", description: "v1", prompt: "Prompt v1" }, makeCtx(project));
    expect(first.isError).toBeFalsy();

    const dup = await tool.run({ name: "code-reviewer", description: "v2", prompt: "Prompt v2" }, makeCtx(project));
    expect(dup.isError).toBe(true);
    expect(dup.content).toContain("already exists");

    const replaced = await tool.run(
      { name: "code-reviewer", description: "v2", prompt: "Prompt v2", overwrite: true },
      makeCtx(project),
    );
    expect(replaced.isError).toBeFalsy();
    const { agents } = loadAgents({ cwd: project, homeDir: tmpDir() });
    const found = agents.find((a) => a.name === "code-reviewer");
    expect(found!.description).toBe("v2");
    expect(found!.systemPrompt).toBe("Prompt v2");
  });

  test("gated in read-only sessions and permission gate", () => {
    const readOnlyNames = toolsForSession({ autonomy: "off", skipPermissions: false }).map((t) => t.name);
    expect(readOnlyNames).not.toContain("GenerateDroid");
    const lowNames = toolsForSession({ autonomy: "low", skipPermissions: false }).map((t) => t.name);
    expect(lowNames).toContain("GenerateDroid");

    const cwd = tmpDir();
    const specDecision = decide("GenerateDroid", { name: "x" }, {
      cwd,
      autonomy: "low",
      interactionMode: "spec",
      skipPermissions: false,
      lists: DEFAULT_COMMAND_LISTS,
    });
    expect(specDecision.decision).toBe("block");

    const offDecision = decide("GenerateDroid", { name: "x" }, {
      cwd,
      autonomy: "off",
      interactionMode: "auto",
      skipPermissions: false,
      lists: DEFAULT_COMMAND_LISTS,
    });
    expect(offDecision.decision).toBe("ask");

    const lowDecision = decide("GenerateDroid", { name: "x" }, {
      cwd,
      autonomy: "low",
      interactionMode: "auto",
      skipPermissions: false,
      lists: DEFAULT_COMMAND_LISTS,
    });
    expect(lowDecision.decision).toBe("allow");
  });
});
