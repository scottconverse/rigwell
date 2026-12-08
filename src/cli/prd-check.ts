// CLI subcommand: `rigwell prd-check "<feature request>" [--prd <path>] [--model <id>] [--cwd <dir>] [--inbox] [--json]`
import { resolve } from "node:path";
import { evaluatePrdRequest } from "../spec/prd-check.ts";
import { findModel, resolveModels } from "../storage/models.ts";
import { loadSettings } from "../storage/settings.ts";

const USAGE = `Usage:
  rigwell prd-check "<feature request>" [--prd <path>] [--model <id>] [--cwd <dir>] [--settings <path>] [--inbox] [--json]`;

export async function prdCheckMain(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }

  let cwd = process.cwd();
  let prdPath: string | undefined;
  let modelId: string | undefined;
  let settingsPath: string | undefined;
  let postToInbox = false;
  let json = false;
  const words: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--cwd") cwd = resolve(argv[++i] ?? "");
    else if (arg === "--prd") prdPath = argv[++i];
    else if (arg === "-m" || arg === "--model") modelId = argv[++i];
    else if (arg === "--settings") settingsPath = resolve(argv[++i] ?? "");
    else if (arg === "--inbox") postToInbox = true;
    else if (arg === "--json") json = true;
    else if (arg.startsWith("-")) {
      process.stderr.write(`rigwell prd-check: unknown option ${arg}\n`);
      return 2;
    } else {
      words.push(arg);
    }
  }

  const request = words.join(" ").trim();
  if (!request) {
    process.stderr.write("rigwell prd-check: feature request text is required\n");
    return 2;
  }

  const loaded = loadSettings({ cwd, runtimeSettingsPath: settingsPath });
  const models = resolveModels(loaded.settings);
  const targetId = modelId ?? loaded.settings.sessionDefaultSettings?.model ?? models[0]?.id;
  const model = targetId ? findModel(models, targetId) : models[0];
  if (!model) {
    process.stderr.write("rigwell prd-check: no configured model found (configure customModels in settings.json or pass --model)\n");
    return 2;
  }

  const result = await evaluatePrdRequest({
    cwd,
    request,
    model,
    prdPath,
    postToInbox,
  });

  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write(`Verdict: ${result.verdict}\n`);
    process.stdout.write(`Rationale: ${result.rationale}\n`);
    if (result.matchedPrinciples.length) {
      process.stdout.write(`Matched Principles: ${result.matchedPrinciples.join("; ")}\n`);
    }
    if (result.violatedNonGoals.length) {
      process.stdout.write(`Violated Non-Goals: ${result.violatedNonGoals.join("; ")}\n`);
    }
    if (result.inboxItemId) {
      process.stdout.write(`Inbox Item: ${result.inboxItemId}\n`);
    }
  }
  return result.verdict === "ESCALATE" ? 1 : 0;
}
