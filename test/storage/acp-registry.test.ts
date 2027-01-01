import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildAcpCustomModelEntry,
  installAcpAgent,
  listInstalledAcpAgents,
  parseAcpRegistryDocument,
  removeAcpAgent,
  resolvePlatformDistribution,
  sha256Hex,
} from "../../src/storage/acp-registry.ts";
import { validateCustomModels } from "../../src/storage/models.ts";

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

describe("ACP registry manifest parsing and platform resolution", () => {
  test("parses index { agents: [...] }, single agent, and distribution.binary schemas", () => {
    const sha = sha256Hex(new TextEncoder().encode("binary-bytes"));
    const fromIndex = parseAcpRegistryDocument({
      agents: [
        {
          id: "demo-agent",
          name: "Demo Agent",
          version: "1.2.3",
          distribution: {
            "windows-x64": { url: "https://example.com/demo.exe", sha256: sha, args: ["acp"] },
            "darwin-arm64": { url: "https://example.com/demo-mac", sha256: sha, args: ["acp"] },
          },
        },
      ],
    });
    expect(fromIndex).toHaveLength(1);
    expect(fromIndex[0]!.id).toBe("demo-agent");
    expect(resolvePlatformDistribution(fromIndex[0]!, "win32-x64")?.key).toBe("windows-x64");
    expect(resolvePlatformDistribution(fromIndex[0]!, "darwin-arm64")?.key).toBe("darwin-arm64");

    const fromBinarySchema = parseAcpRegistryDocument({
      id: "nested-agent",
      name: "Nested Agent",
      version: "0.9.0",
      distribution: {
        binary: {
          "linux-x64": {
            archive: "https://example.com/nested-linux",
            sha256: sha,
            cmd: "nested",
            args: ["--acp"],
          },
        },
      },
    });
    expect(fromBinarySchema).toHaveLength(1);
    expect(fromBinarySchema[0]!.distribution["linux-x64"]?.url).toBe("https://example.com/nested-linux");
    expect(fromBinarySchema[0]!.distribution["linux-x64"]?.binary).toBe("nested");
  });
});

describe("ACP registry SHA-256 verified install and removal", () => {
  test("installs verified binary from HTTP registry, builds valid customModel entry, and removes cleanly", async () => {
    const toolsDir = tempDir("rigwell-acp-tools-");
    const payload = new TextEncoder().encode("#!/bin/sh\necho acp\n");
    const digest = sha256Hex(payload);
    const platKey = `${process.platform}-${process.arch}`;

    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      port: 0,
      fetch(req): Response {
        const u = new URL(req.url);
        if (u.pathname === "/registry.json") {
          return Response.json({
            agents: [
              {
                id: "echo-acp",
                name: "Echo ACP",
                version: "0.1.0",
                description: "Test ACP agent",
                distribution: {
                  [platKey]: {
                    url: `http://127.0.0.1:${server.port}/bin/echo-acp`,
                    sha256: digest,
                    args: ["acp"],
                  },
                },
              },
            ],
          });
        }
        if (u.pathname === "/bin/echo-acp") {
          return new Response(payload);
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const installed = await installAcpAgent("echo-acp", {
        registry: `http://127.0.0.1:${server.port}/registry.json`,
        toolsDir,
      });

      expect(installed.id).toBe("echo-acp");
      expect(installed.version).toBe("0.1.0");
      expect(installed.sha256).toBe(digest);
      expect(existsSync(installed.binaryPath)).toBe(true);
      expect(readFileSync(installed.binaryPath, "utf8")).toBe("#!/bin/sh\necho acp\n");
      expect(installed.command).toEqual([installed.binaryPath, "acp"]);

      // Manifest persistence
      const listed = listInstalledAcpAgents(toolsDir);
      expect(listed).toHaveLength(1);
      expect(listed[0]!.id).toBe("echo-acp");

      // Generated customModels entry passes validateCustomModels
      const entry = buildAcpCustomModelEntry(installed);
      const validated = validateCustomModels({ customModels: [entry] });
      expect(validated.problems).toHaveLength(0);
      expect(validated.models[0]?.executionBackend).toBe("acp");
      expect(validated.models[0]?.command).toEqual(installed.command);

      // Remove cleans up disk and manifest
      expect(removeAcpAgent("echo-acp", toolsDir)).toBe(true);
      expect(existsSync(installed.binaryPath)).toBe(false);
      expect(listInstalledAcpAgents(toolsDir)).toHaveLength(0);
      expect(removeAcpAgent("echo-acp", toolsDir)).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  test("rejects install on SHA-256 mismatch and leaves zero installed files", async () => {
    const toolsDir = tempDir("rigwell-acp-badsha-");
    const regDir = tempDir("rigwell-acp-reg-");
    const binFile = path.join(regDir, "tampered-bin");
    writeFileSync(binFile, "tampered payload", "utf8");

    const regFile = path.join(regDir, "registry.json");
    const wrongSha = "0".repeat(64);
    const platKey = `${process.platform}-${process.arch}`;
    writeFileSync(
      regFile,
      JSON.stringify({
        agents: [
          {
            id: "tampered-agent",
            name: "Tampered Agent",
            version: "1.0.0",
            distribution: {
              [platKey]: { url: binFile, sha256: wrongSha },
            },
          },
        ],
      }),
      "utf8",
    );

    await expect(
      installAcpAgent("tampered-agent", { registry: regFile, toolsDir }),
    ).rejects.toThrow(/SHA-256 verification failed/);

    expect(listInstalledAcpAgents(toolsDir)).toHaveLength(0);
    expect(existsSync(path.join(toolsDir, "tampered-agent"))).toBe(false);
  });

  test("rejects install when SHA-256 digest is missing or agent id attempts path traversal", async () => {
    const toolsDir = tempDir("rigwell-acp-nosha-");
    const regDir = tempDir("rigwell-acp-reg2-");
    const binFile = path.join(regDir, "unsigned-bin");
    writeFileSync(binFile, "unsigned payload", "utf8");

    const regFile = path.join(regDir, "registry.json");
    const platKey = `${process.platform}-${process.arch}`;
    writeFileSync(
      regFile,
      JSON.stringify({
        agents: [
          {
            id: "unsigned-agent",
            name: "Unsigned Agent",
            version: "1.0.0",
            distribution: {
              [platKey]: { url: binFile, sha256: "" },
            },
          },
        ],
      }),
      "utf8",
    );

    await expect(
      installAcpAgent("unsigned-agent", { registry: regFile, toolsDir }),
    ).rejects.toThrow(/missing or invalid SHA-256 digest/);

    await expect(
      installAcpAgent("../escape", { registry: regFile, toolsDir }),
    ).rejects.toThrow(/Invalid agent id/);
  });
});

describe("ACP model id reasoning-effort suffix", () => {
  const parse = (model: string, extra: Record<string, unknown> = {}) =>
    validateCustomModels({
      customModels: [
        {
          model,
          displayName: "ACP model",
          provider: "generic-chat-completion-api",
          executionBackend: "acp",
          command: ["rigwell", "acp"],
          ...extra,
        },
      ],
    });

  test("derives reasoningEffort from an ACP model id suffix and lets an explicit profile effort win", () => {
    expect(parse("gemini-4-neon-xhigh").models[0]?.reasoningEffort).toBe("xhigh");
    expect(parse("claude-opus-5-5-medium").models[0]?.reasoningEffort).toBe("medium");
    expect(parse("vendor/model:low").models[0]?.reasoningEffort).toBe("low");
    expect(parse("fixture_model_high").models[0]?.reasoningEffort).toBe("high");
    expect(parse("gemini-4-neon-xhigh", { reasoningEffort: "low" }).models[0]?.reasoningEffort).toBe("low");
    expect(parse("gemini-4-neon-high").models[0]?.reasoningEffort).toBe("high");
  });

  test("does not derive an effort for non-ACP models or ids without a suffix", () => {
    expect(parse("gemini-4-neon").models[0]?.reasoningEffort).toBeUndefined();
    expect(
      validateCustomModels({
        customModels: [{ model: "gpt-xhigh", provider: "openai", baseUrl: "http://127.0.0.1:4000/v1", apiKey: "k" }],
      }).models[0]?.reasoningEffort,
    ).toBeUndefined();
  });
});
