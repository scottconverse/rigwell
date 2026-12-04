import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ALL_DOCTOR_CHECKS,
  DEFAULT_DOCTOR_CHECKS,
  OPT_IN_DOCTOR_CHECKS,
  doctorMain,
  runDoctor,
} from "../../src/cli/doctor.ts";
import { tmpEnv, writeJson } from "../storage/helpers.ts";

describe("rigwell doctor", () => {
  test("defines 16 checks with 4 opt-in checks excluded by default", () => {
    expect(ALL_DOCTOR_CHECKS).toHaveLength(16);
    expect(OPT_IN_DOCTOR_CHECKS).toEqual(["inference", "custom-models", "mcp", "exec"]);
    expect(DEFAULT_DOCTOR_CHECKS).toHaveLength(12);
    for (const optIn of OPT_IN_DOCTOR_CHECKS) {
      expect(DEFAULT_DOCTOR_CHECKS).not.toContain(optIn);
    }
  });

  test("runDoctor runs 12 default checks and returns structured results", async () => {
    const env = tmpEnv();
    try {
      const report = await runDoctor({ cwd: env.root, timeoutMs: 5000 });
      expect(report.checks.map((c) => c.name)).toEqual([...DEFAULT_DOCTOR_CHECKS]);
      for (const c of report.checks) {
        expect(["ok", "warn", "fail", "skip"]).toContain(c.status);
        expect(typeof c.summary).toBe("string");
        expect(c.summary.length).toBeGreaterThan(0);
        expect(typeof c.durationMs).toBe("number");
        expect(c.durationMs).toBeGreaterThanOrEqual(0);
      }
      const total = report.summary.ok + report.summary.warn + report.summary.fail + report.summary.skip;
      expect(total).toBe(12);
    } finally {
      env.cleanup();
    }
  });

  test("runDoctor with checks='all' runs all 16 checks", async () => {
    const env = tmpEnv();
    try {
      writeJson(path.join(env.rigwellHome, "settings.json"), {
        customModels: [
          {
            model: "test-model",
            displayName: "Test Model",
            provider: "openai",
            baseUrl: "https://example.invalid/v1",
            apiKey: "sk-real-test-key-123456",
          },
        ],
      });
      const report = await runDoctor({
        cwd: env.root,
        checks: "all",
        timeoutMs: 5000,
        fetch: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
        probeInference: async () => ({ text: "OK" }),
      });
      expect(report.checks.map((c) => c.name)).toEqual([...ALL_DOCTOR_CHECKS]);
      const byName = Object.fromEntries(report.checks.map((c) => [c.name, c]));
      expect(byName["custom-models"]!.status).toBe("ok");
      expect(byName.connectivity!.status).toBe("ok");
      expect(byName.inference!.status).toBe("ok");
      expect(byName.mcp!.status).toBe("skip");
      expect(byName.exec!.status).toBe("ok");
    } finally {
      env.cleanup();
    }
  });

  test("config check fails on invalid JSON and succeeds on valid settings", async () => {
    const env = tmpEnv();
    try {
      const settingsPath = path.join(env.rigwellHome, "settings.json");
      writeFileSync(settingsPath, "{ invalid json", "utf8");
      const bad = await runDoctor({ cwd: env.root, checks: ["config"] });
      expect(bad.checks[0]!.status).toBe("fail");
      expect(bad.checks[0]!.fix).toBeTruthy();

      writeJson(settingsPath, { diffMode: "unified" });
      const good = await runDoctor({ cwd: env.root, checks: ["config"] });
      expect(good.checks[0]!.status).toBe("ok");
    } finally {
      env.cleanup();
    }
  });

  test("proxy and certs checks flag misconfigurations", async () => {
    const env = tmpEnv();
    try {
      const badProxy = await runDoctor({
        cwd: env.root,
        checks: ["proxy"],
        env: { HTTPS_PROXY: "not a valid url" },
      });
      expect(badProxy.checks[0]!.status).toBe("fail");

      const okProxy = await runDoctor({
        cwd: env.root,
        checks: ["proxy"],
        env: { HTTPS_PROXY: "http://user:secret@proxy.local:8080" },
      });
      expect(okProxy.checks[0]!.status).toBe("ok");
      expect(JSON.stringify(okProxy.checks[0]!.details)).not.toContain("secret");

      const warnCerts = await runDoctor({
        cwd: env.root,
        checks: ["certs"],
        env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
      });
      expect(warnCerts.checks[0]!.status).toBe("warn");

      const failCerts = await runDoctor({
        cwd: env.root,
        checks: ["certs"],
        env: { NODE_EXTRA_CA_CERTS: path.join(env.root, "does-not-exist.pem") },
      });
      expect(failCerts.checks[0]!.status).toBe("fail");
    } finally {
      env.cleanup();
    }
  });

  test("daemon check detects running vs stale vs absent daemon.json", async () => {
    const env = tmpEnv();
    try {
      const absent = await runDoctor({ cwd: env.root, checks: ["daemon"] });
      expect(absent.checks[0]!.status).toBe("warn");

      writeJson(path.join(env.rigwellHome, "daemon.json"), {
        pid: process.pid,
        socketPath: path.join(env.rigwellHome, "daemon.sock"),
      });
      const alive = await runDoctor({ cwd: env.root, checks: ["daemon"] });
      expect(alive.checks[0]!.status).toBe("ok");

      writeJson(path.join(env.rigwellHome, "daemon.json"), {
        pid: 999_999_999,
        socketPath: path.join(env.rigwellHome, "daemon.sock"),
      });
      const stale = await runDoctor({ cwd: env.root, checks: ["daemon"] });
      expect(stale.checks[0]!.status).toBe("warn");
      expect(stale.checks[0]!.summary).toContain("stale");
    } finally {
      env.cleanup();
    }
  });

  test("enforces per-check timeoutMs", async () => {
    const env = tmpEnv();
    try {
      writeJson(path.join(env.rigwellHome, "settings.json"), {
        customModels: [
          {
            model: "slow-model",
            provider: "openai",
            baseUrl: "https://example.invalid/v1",
            apiKey: "sk-real-test-key-123456",
          },
        ],
      });
      const report = await runDoctor({
        cwd: env.root,
        checks: ["inference"],
        timeoutMs: 50,
        probeInference: ({ signal }) =>
          new Promise((resolve, reject) => {
            const t = setTimeout(() => resolve({ text: "late" }), 5000);
            signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("aborted"));
            });
          }),
      });
      expect(report.ok).toBe(false);
      expect(report.checks[0]!.status).toBe("fail");
      expect(report.checks[0]!.summary).toContain("Timed out after 50ms");
    } finally {
      env.cleanup();
    }
  });

  test("doctorMain supports --json, --verbose, --checks, --timeout and rejects bad flags", async () => {
    const env = tmpEnv();
    try {
      let stdout = "";
      let stderr = "";
      const code = await doctorMain(["--json", "--checks", "system,updates,exec", "--timeout", "5000"], {
        cwd: env.root,
        stdout: (s) => (stdout += s),
        stderr: (s) => (stderr += s),
      });
      expect(code).toBe(0);
      expect(stderr).toBe("");
      const parsed = JSON.parse(stdout);
      expect(parsed.ok).toBe(true);
      expect(parsed.checks.map((c: any) => c.name)).toEqual(["system", "updates", "exec"]);

      let verboseOut = "";
      const vCode = await doctorMain(["--verbose", "--checks", "system"], {
        cwd: env.root,
        stdout: (s) => (verboseOut += s),
      });
      expect(vCode).toBe(0);
      expect(verboseOut).toContain("[OK]");
      expect(verboseOut).toContain("details:");

      let errText = "";
      const badCode = await doctorMain(["--checks", "nonexistent"], {
        cwd: env.root,
        stderr: (s) => (errText += s),
      });
      expect(badCode).toBe(2);
      expect(errText).toContain("unknown check");

      mkdirSync(path.join(env.root, "sub"), { recursive: true });
      let helpOut = "";
      expect(await doctorMain(["--help"], { stdout: (s) => (helpOut += s) })).toBe(0);
      expect(helpOut).toContain("rigwell doctor");
    } finally {
      env.cleanup();
    }
  });
});
