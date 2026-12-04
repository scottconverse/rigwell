// Agent tools for automations and session loops (spec 16.7): CreateAutomation, ListAutomations, ReadAutomation,
// EditAutomation, DeleteAutomation, RunAutomation and Loop. The daemon registers them on every session through the
// `extraTools` connection option. Mutating tools always ask for approval (see src/permissions/gate.ts), so an unattended
// automation run, which cannot prompt, can never create or change automations.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Tool, ToolOutput } from "../core/types.ts";
import { rigwellHome } from "../storage/paths.ts";
import { loopIntervalToCron, type CronRecord } from "./crons.ts";
import { hasProjectAutomations } from "./projects.ts";
import { instantiateTemplate, listTemplates } from "./templates.ts";
import { localService } from "./local-services.ts";
import { machineTimeZone, nextRun, parseSchedule, normalizeSchedule, validTimeZone } from "./schedule.ts";
import type { createAutomationService } from "./index.ts";

type Service = ReturnType<typeof createAutomationService>;
const ok = (v: unknown): ToolOutput => ({ content: typeof v === "string" ? v : JSON.stringify(v, null, 2) });
const fail = (m: string): ToolOutput => ({ content: m, isError: true });
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const FIELDS = {
  name: { type: "string", description: "Short name; the folder name is derived from it." },
  schedule: {
    type: "string",
    description:
      'When to run: hourly, daily, weekly, monthly, a 5-field cron, "every 30m" / "every 2h" / "every 1d", or a phrase such as ' +
      '"every weekday at 9am", "daily at 18:30", "every monday". Phrases are turned into cron once, when saved.',
  },
  instructions: { type: "string", description: "The prompt each run starts with. Write it so it works with no one watching." },
  description: { type: "string" },
  model: { type: "string", description: "Model id for the runs. Leave out for the default." },
  reasoningEffort: { type: "string" },
  workingDirectory: { type: "string", description: "Folder the runs work in. Defaults to the automation's own folder." },
  machine: { type: "string", description: "Saved remote machine name. Omit to run locally. Remote runs use that machine's settings and credentials." },
  timezone: { type: "string", description: "IANA zone the schedule is read in. Defaults to the machine zone." },
  autonomy: { type: "string", enum: ["off", "low", "medium", "high"], description: "Autonomy for runs (default high). Anything needing approval is denied." },
  trigger: { type: "string", enum: ["schedule", "webhook", "github", "ci", "slack", "chained"] },
  eventTrigger: { type: "object", description: "Event trigger configuration: GitHub/CI repos, events, branch and optional polling/webhook; Slack stored credential names, events, channels and text pattern; chained source automation IDs and status. Never include tokens." },
  postResult: { type: "boolean", description: "Allow results to be posted to the verified source issue, PR or Slack thread. Default false." },
  targetSessionId: { type: "string", description: "Add each run's prompt to this existing session instead of starting a new one." },
} as const;

const FM_KEYS = ["name", "schedule", "description", "model", "reasoningEffort", "workingDirectory", "machine", "timezone", "autonomy", "trigger", "eventTrigger", "postResult", "targetSessionId"] as const;

function pick(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of FM_KEYS) if (input[k] !== undefined) out[k] = input[k];
  return out;
}

/** Reads `loop.md` from the project folder (.rigwell/loop.md), then from the Rigwell home. */
function defaultLoopPrompt(cwd: string): string | undefined {
  for (const f of [join(cwd, ".rigwell", "loop.md"), join(rigwellHome(), "loop.md")]) {
    try { if (existsSync(f)) { const t = readFileSync(f, "utf8").trim(); if (t) return t; } } catch { /* next */ }
  }
  return undefined;
}

export function automationTools(svc: Service): Tool[] {
  const m = svc.manager;
  const guard = (f: () => ToolOutput | Promise<ToolOutput>) => async () => {
    try { return await f(); } catch (e) { return fail((e as Error).message); }
  };
  /** Remember the session's project when it has automations of its own. */
  const learn = (cwd: string) => { if (hasProjectAutomations(cwd)) m.addProject(cwd); };

  const create: Tool = {
    name: "CreateAutomation",
    category: "other",
    description:
      "Save a prompt as an automation: a folder the daemon runs on a schedule in its own unattended session. Creating one does not start a run. " +
      "Automations only run while the Rigwell daemon is running. Use scope \"project\" to keep it in this project's .rigwell/automations folder " +
      "(default is the user's home folder). Returns the saved automation with its next run time.",
    inputSchema: { type: "object", properties: {
      ...FIELDS, scope: { type: "string", enum: ["user", "project"] },
      templateId: { type: "string", description: "Start from a template (see ListAutomationTemplates). Its name, schedule and prompt are used unless you give your own." },
      parameters: { type: "object", description: "Values for the template's parameters, by key." },
    }, required: [] },
    async run(input, ctx) {
      return await guard(() => {
        const tid = str(input.templateId);
        const tpl = tid ? instantiateTemplate(tid, (input.parameters ?? {}) as Record<string, unknown>) : undefined;
        const instructions = str(input.instructions) ?? tpl?.instructions;
        if (!instructions) return fail("instructions is required");
        const projectDir = input.scope === "project" ? ctx.cwd : undefined;
        const fm = { ...(tpl ? { name: tpl.name, description: tpl.description, schedule: tpl.schedule, autonomy: tpl.autonomy, tags: tpl.tags } : {}), ...pick(input) };
        const a = m.create(fm as never, instructions, projectDir);
        return ok(svc.view(a));
      })();
    },
  };

  const list: Tool = {
    name: "ListAutomations",
    category: "read",
    description: "List the automations the daemon knows about (user and project), with schedule, status, last run and next run.",
    inputSchema: { type: "object", properties: { includePaused: { type: "boolean", description: "Include paused automations (default true)." } } },
    async run(input, ctx) {
      return await guard(() => {
        learn(ctx.cwd);
        const all = m.list().map(svc.view).map((v) => ({
          id: v.id, name: v.name, schedule: v.schedule, status: v.status, source: v.source, nextRunAt: v.nextRunAt,
          lastRunAt: v.lastRunAt, lastRunStatus: v.lastRunStatus, ...(v.pausedReason ? { pausedReason: v.pausedReason } : {}),
          ...(v.isValid ? {} : { invalidReason: v.invalidReason, error: v.error }),
        }));
        return ok({ automations: input.includePaused === false ? all.filter((a) => a.status !== "paused") : all });
      })();
    },
  };

  const read: Tool = {
    name: "ReadAutomation",
    category: "read",
    description: "Show one automation in full: settings, its instructions, and its most recent runs.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Automation id or folder name." } }, required: ["id"] },
    async run(input, ctx) {
      return await guard(() => {
        learn(ctx.cwd);
        const id = str(input.id);
        if (!id) return fail("id is required");
        const a = m.find(id);
        return ok({ ...svc.view(a), recentRuns: m.history(a.id).slice(0, 5).map((r) => ({ runId: r.runId, status: r.status, trigger: r.trigger, startedAt: r.startedAt, failureReason: r.failureReason, errorMessage: r.errorMessage, sessionId: r.sessionId, mcpUnavailable: r.mcpUnavailable })) });
      })();
    },
  };

  const edit: Tool = {
    name: "EditAutomation",
    category: "other",
    description:
      "Change an automation. Send only the fields to change. `paused: true|false` pauses or resumes it (resuming also clears an automatic pause). " +
      "A schedule phrase is converted to cron when saved.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, ...FIELDS, paused: { type: "boolean" } },
      required: ["id"],
    },
    async run(input, ctx) {
      return await guard(() => {
        learn(ctx.cwd);
        const id = str(input.id);
        if (!id) return fail("id is required");
        const patch = pick(input);
        if (typeof input.paused === "boolean") patch.paused = input.paused;
        const a = m.update(id, patch as never, typeof input.instructions === "string" ? input.instructions : undefined);
        return ok(svc.view(a));
      })();
    },
  };

  const del: Tool = {
    name: "DeleteAutomation",
    category: "other",
    description: "Delete an automation and its folder (notes, reports and run history included). This cannot be undone.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    async run(input, ctx) {
      return await guard(() => {
        learn(ctx.cwd);
        const id = str(input.id);
        if (!id) return fail("id is required");
        const a = m.find(id);
        m.delete(a.id);
        return ok(`Deleted automation "${a.fm.name}".`);
      })();
    },
  };

  const run: Tool = {
    name: "RunAutomation",
    category: "other",
    description: "Start an automation now, in its own unattended session. Returns the run id at once; the run finishes in the background.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    async run(input, ctx) {
      return await guard(() => {
        learn(ctx.cwd);
        const id = str(input.id);
        if (!id) return fail("id is required");
        const { runId, done } = m.run(id);
        done.catch(() => {});
        return ok({ runId, note: "Started. Use ReadAutomation to see how the run ended." });
      })();
    },
  };

  const loop: Tool = {
    name: "Loop",
    category: "other",
    description:
      "Repeat a prompt in this session on an interval, or attach a continuous session goal. action \"start\" needs `interval` (30m, 2h; minutes 1,2,3,4,5,6,10,12,15,20,30 or hours 1,2,3,4,6,8,12,24) " +
      "and optionally `prompt` (without one, loop.md from the project, then the Rigwell home, is used) and `maxContinuations`. The prompt is added to this session only while it is open " +
      "and idle; a tick is skipped when the previous prompt is still waiting. action \"goal\" sets (with `prompt`, optional `maxContinuations` and `stopPhrase`) or reads the continuous session goal; " +
      "action \"cancel_goal\" cancels it. action \"list\" shows this session's loops and goal; \"stop\" ends one (`id`), `id: \"goal\"`, or all (`id: \"all\"`).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "list", "stop", "goal", "cancel_goal"] },
        interval: { type: "string" },
        prompt: { type: "string" },
        id: { type: "string" },
        maxContinuations: { type: "number", description: "Maximum automatic continuations (positive integer)." },
        stopPhrase: { type: "string", description: "Phrase that marks a session goal complete (default GOAL_COMPLETE)." },
      },
      required: ["action"],
    },
    async run(input, ctx) {
      return await guard(() => {
        const mine = () => svc.crons.list({ sessionId: ctx.sessionId }).filter((c) => c.source === "loop_command");
        const parseMax = (): number | undefined => {
          if (input.maxContinuations === undefined) return undefined;
          const n = Number(input.maxContinuations);
          if (!Number.isInteger(n) || n < 1) throw new Error("maxContinuations must be a positive integer");
          return n;
        };
        switch (input.action) {
          case "start": {
            const interval = str(input.interval);
            if (!interval) return fail("interval is required, for example 30m or 2h");
            const prompt = str(input.prompt) ?? defaultLoopPrompt(ctx.cwd);
            if (!prompt) return fail("No prompt given and no loop.md found in the project or the Rigwell home.");
            const maxContinuations = parseMax();
            const expression = loopIntervalToCron(interval, new Date(svc.clock.now()));
            const c = svc.emitCron(svc.crons.create({ sessionId: ctx.sessionId, prompt, expression, source: "loop_command", recurring: true, maxContinuations }));
            return ok({ id: c.id, expression: c.schedule.expression, nextRunAt: c.schedule.nextRunAt, ...(c.maxContinuations !== undefined ? { maxContinuations: c.maxContinuations } : {}), note: "Loops fire only while the Rigwell daemon runs and this session is open." });
          }
          case "list": return ok({
            loops: mine().map((c: CronRecord) => ({ id: c.id, status: c.status, expression: c.schedule.expression, nextRunAt: c.schedule.nextRunAt, fireCount: c.stats.fireCount, ...(c.maxContinuations !== undefined ? { maxContinuations: c.maxContinuations } : {}), prompt: c.prompt.slice(0, 200) })),
            goal: svc.crons.getSessionGoal(ctx.sessionId),
          });
          case "goal": {
            const prompt = str(input.prompt);
            if (!prompt) return ok({ goal: svc.crons.getSessionGoal(ctx.sessionId) });
            const maxContinuations = parseMax();
            const stopPhrase = str(input.stopPhrase);
            const goal = svc.crons.setSessionGoal(ctx.sessionId, { prompt, maxContinuations, stopPhrase });
            return ok({ goal });
          }
          case "cancel_goal": {
            const goal = svc.crons.cancelSessionGoal(ctx.sessionId);
            if (!goal) return fail("No session goal in this session.");
            return ok({ goal });
          }
          case "stop": {
            const id = str(input.id);
            if (!id) return fail("id is required (a loop id, \"goal\", or \"all\")");
            if (id === "goal") {
              const goal = svc.crons.cancelSessionGoal(ctx.sessionId);
              if (!goal) return fail("No session goal in this session.");
              return ok({ goal });
            }
            const targets = id === "all" ? mine() : mine().filter((c) => c.id === id);
            if (!targets.length) return fail(id === "all" ? "No loops in this session." : `No loop ${id} in this session.`);
            for (const c of targets) svc.emitCron(svc.crons.delete(c.id));
            return ok(`Stopped ${targets.length} loop${targets.length === 1 ? "" : "s"}.`);
          }
          default: return fail("action must be start, list, stop, goal or cancel_goal");
        }
      })();
    },
  };

  const templates: Tool = {
    name: "ListAutomationTemplates",
    category: "read",
    description: "List the ready-made automation templates: id, name, what it does, default schedule and the parameters to fill in. Use an id with CreateAutomation `templateId`.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      return ok({ templates: listTemplates().map((t) => ({ id: t.id, name: t.name, description: t.description, category: t.category, schedule: t.schedule, autonomy: t.autonomy, parameters: t.parameters })) });
    },
  };

  const preview: Tool = {
    name: "PreviewSchedule",
    category: "read",
    description:
      "Check a schedule without saving anything. Accepts what CreateAutomation accepts (preset, cron, \"every 2h\", or a phrase such as \"every weekday at 9am\"). " +
      "Returns the schedule as it would be stored and the next run times in the given time zone (default: the machine's), or says why it cannot be understood.",
    inputSchema: { type: "object", properties: { schedule: { type: "string" }, timezone: { type: "string" }, count: { type: "number", description: "How many run times to return (1 to 10, default 3)." } }, required: ["schedule"] },
    async run(input) {
      return await guard(() => {
        const text = str(input.schedule);
        if (!text) return fail("schedule is required");
        const tz = str(input.timezone) ?? machineTimeZone();
        if (!validTimeZone(tz)) return fail(`unknown time zone: ${tz}`);
        const stored = normalizeSchedule(text);
        const parsed = parseSchedule(stored);
        const count = Math.min(10, Math.max(1, Math.floor(Number(input.count)) || 3));
        const now = svc.clock.now();
        const runs: string[] = [];
        for (let t = now; runs.length < count; ) {
          const n = nextRun(parsed, t, tz, now);
          if (n === undefined) break;
          runs.push(new Date(n).toISOString());
          t = n;
        }
        return ok({ stored, kind: parsed.kind, timezone: tz, nextRunsUtc: runs });
      })();
    },
  };

  const install: Tool = {
    name: "InstallLocalService", category: "other",
    description: "Install a local code-review, triage or QA service as a project automation. Always requires approval showing these settings, including any result posting. Does not run immediately. Push sources require a signed GitHub webhook; PR/issues can poll. QA runs only the configured local dev command against a matching source HEAD. Use the install-code-review, install-triage or install-qa skill first.",
    inputSchema: { type: "object", properties: {
      service: { type: "string", enum: ["code-review", "triage", "qa"] }, repo: { type: "string", description: "GitHub owner/name" },
      workingDirectory: FIELDS.workingDirectory, model: FIELDS.model, postResult: FIELDS.postResult,
      source: { type: "string", enum: ["pull-request", "push"] }, branch: { type: "string", description: "Exact branch, required for push" },
      transport: { type: "string", enum: ["poll", "webhook"] }, tokenCredential: { type: "string", description: "Optional stored GitHub credential name" },
      devCommand: { type: "string", description: "QA only: single user-approved command to start the local server" },
      url: { type: "string", description: "QA only: loopback HTTP(S) URL" }, flows: { type: "string", description: "QA only: changed flows to test" },
    }, required: ["service", "repo"], additionalProperties: false },
    async run(input, ctx) { return guard(() => {
      const built = localService(input, ctx.cwd);
      return ok(svc.view(m.create(built.fm, built.instructions, built.project)));
    })(); },
  };
  return [create, list, read, edit, del, run, loop, templates, preview, install];
}
