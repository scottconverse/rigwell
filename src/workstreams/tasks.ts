// Structured Workstream Tasks stored under <workstreamDir>/shared/tasks/<id>/task.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { atomicJson, type WorkstreamStore } from "./store.ts";

export const TASK_STATUSES = ["todo", "in_progress", "in_review", "done", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type TaskLink =
  | { session_id: string }
  | { pr_url: string }
  | { document: { path: string; label?: string } }
  | { url: { url: string; label?: string } }
  | { experiment: { path: string; label?: string } };

export interface TaskStatusHistoryEntry {
  status: TaskStatus;
  at: number;
  by?: string;
}

export interface TaskRecord {
  id: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  stage?: string;
  fields?: Record<string, unknown>;
  links: TaskLink[];
  status_history: TaskStatusHistoryEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface CreateTaskInput {
  id?: string;
  title: string;
  notes?: string;
  status?: TaskStatus;
  stage?: string;
  fields?: Record<string, unknown>;
  links?: TaskLink[];
}

export interface UpdateTaskInput {
  title?: string;
  notes?: string | null;
  status?: TaskStatus;
  stage?: string | null;
  fields?: Record<string, unknown>;
  links?: TaskLink[];
}

export interface ListTasksResult {
  tasks: TaskRecord[];
  unreadable: string[];
}

export const MAX_WORKSTREAM_TASKS = 100;

const TASK_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function tasksRoot(store: WorkstreamStore): string {
  return join(store.path("shared"), "tasks");
}

function safeTaskId(id: unknown): string {
  if (typeof id !== "string" || !TASK_ID_RE.test(id)) {
    throw new Error("Invalid task id");
  }
  return id;
}

function taskDir(store: WorkstreamStore, id: string): string {
  return join(tasksRoot(store), safeTaskId(id));
}

function taskFile(store: WorkstreamStore, id: string): string {
  return join(taskDir(store, id), "task.json");
}

function parseStatus(value: unknown, fallback?: TaskStatus): TaskStatus {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value)) {
    return value as TaskStatus;
  }
  throw new Error(`Invalid task status: must be one of ${TASK_STATUSES.join(", ")}`);
}

function validateLink(raw: unknown): TaskLink {
  if (!isPlain(raw)) throw new Error("Each link must be an object");
  const keys = Object.keys(raw);
  if (keys.length !== 1) throw new Error("Each link must have exactly one target key");
  const key = keys[0]!;
  if (key === "session_id") {
    if (typeof raw.session_id !== "string" || !raw.session_id.trim()) throw new Error("link.session_id must be a non-empty string");
    return { session_id: raw.session_id.trim() };
  }
  if (key === "pr_url") {
    if (typeof raw.pr_url !== "string" || !raw.pr_url.trim()) throw new Error("link.pr_url must be a non-empty string");
    return { pr_url: raw.pr_url.trim() };
  }
  if (key === "document") {
    const doc = raw.document;
    if (!isPlain(doc) || typeof doc.path !== "string" || !doc.path.trim()) throw new Error("link.document.path must be a non-empty string");
    if (doc.label !== undefined && typeof doc.label !== "string") throw new Error("link.document.label must be a string");
    return { document: { path: doc.path.trim(), ...(doc.label !== undefined ? { label: doc.label } : {}) } };
  }
  if (key === "url") {
    const u = raw.url;
    if (!isPlain(u) || typeof u.url !== "string" || !u.url.trim()) throw new Error("link.url.url must be a non-empty string");
    if (u.label !== undefined && typeof u.label !== "string") throw new Error("link.url.label must be a string");
    return { url: { url: u.url.trim(), ...(u.label !== undefined ? { label: u.label } : {}) } };
  }
  if (key === "experiment") {
    const exp = raw.experiment;
    if (!isPlain(exp) || typeof exp.path !== "string" || !exp.path.trim()) throw new Error("link.experiment.path must be a non-empty string");
    if (exp.label !== undefined && typeof exp.label !== "string") throw new Error("link.experiment.label must be a string");
    return { experiment: { path: exp.path.trim(), ...(exp.label !== undefined ? { label: exp.label } : {}) } };
  }
  throw new Error(`Unsupported link type: ${key}`);
}

export function linkTargetKey(link: TaskLink): string {
  if ("session_id" in link) return `session_id:${link.session_id}`;
  if ("pr_url" in link) return `pr_url:${link.pr_url}`;
  if ("document" in link) return `document:${link.document.path}`;
  if ("url" in link) return `url:${link.url.url}`;
  return `experiment:${link.experiment.path}`;
}

export function dedupeLinks(existing: TaskLink[], incoming: TaskLink[]): TaskLink[] {
  const out = [...existing];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < out.length; i++) {
    indexByKey.set(linkTargetKey(out[i]!), i);
  }
  for (const link of incoming) {
    const key = linkTargetKey(link);
    const idx = indexByKey.get(key);
    if (idx !== undefined) {
      out[idx] = link;
    } else {
      indexByKey.set(key, out.length);
      out.push(link);
    }
  }
  return out;
}

function parseLinks(raw: unknown): TaskLink[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("links must be an array");
  return dedupeLinks([], raw.map(validateLink));
}

function countTaskDirs(store: WorkstreamStore): number {
  const root = tasksRoot(store);
  if (!existsSync(root)) return 0;
  try {
    return readdirSync(root).filter((entry) => {
      try {
        return statSync(join(root, entry)).isDirectory();
      } catch {
        return false;
      }
    }).length;
  } catch {
    return 0;
  }
}

function isValidTaskRecord(v: unknown): v is TaskRecord {
  if (!isPlain(v)) return false;
  return (
    typeof v.id === "string" &&
    typeof v.title === "string" &&
    typeof v.status === "string" &&
    (TASK_STATUSES as readonly string[]).includes(v.status) &&
    Array.isArray(v.links) &&
    Array.isArray(v.status_history) &&
    typeof v.createdAt === "number" &&
    typeof v.updatedAt === "number"
  );
}

// Per-task async mutex so concurrent UpdateTask calls serialize cleanly.
const taskLocks = new Map<string, Promise<void>>();

async function withTaskLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = taskLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  const chained = prev.then(() => next);
  taskLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (taskLocks.get(key) === chained) taskLocks.delete(key);
  }
}

export function createTask(store: WorkstreamStore, input: Record<string, unknown>, by?: string): TaskRecord {
  if (countTaskDirs(store) >= MAX_WORKSTREAM_TASKS) {
    throw new Error(`Workstream task limit reached (max ${MAX_WORKSTREAM_TASKS} tasks)`);
  }
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new Error("title is required");

  const status = parseStatus(input.status, "todo");
  if (input.notes !== undefined && typeof input.notes !== "string") throw new Error("notes must be a string");
  if (input.stage !== undefined && typeof input.stage !== "string") throw new Error("stage must be a string");

  let fields: Record<string, unknown> | undefined;
  if (input.fields !== undefined) {
    if (!isPlain(input.fields)) throw new Error("fields must be a plain object");
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input.fields)) {
      if (v !== null && v !== undefined) cleaned[k] = v;
    }
    if (Object.keys(cleaned).length > 0) fields = cleaned;
  }

  const links = parseLinks(input.links);
  const id = input.id !== undefined ? safeTaskId(input.id) : crypto.randomUUID();
  const dir = taskDir(store, id);
  const file = join(dir, "task.json");
  if (existsSync(file)) throw new Error(`Task ${id} already exists`);

  const now = Date.now();
  const record: TaskRecord = {
    id,
    title,
    ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
    status,
    ...(typeof input.stage === "string" && input.stage.trim() ? { stage: input.stage.trim() } : {}),
    ...(fields ? { fields } : {}),
    links,
    status_history: [{ status, at: now, ...(by ? { by } : {}) }],
    createdAt: now,
    updatedAt: now,
  };

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicJson(file, record);
  store.event("task_created", { taskId: record.id, title: record.title, status: record.status });
  return record;
}

export function readTask(store: WorkstreamStore, taskId: string): TaskRecord {
  const id = safeTaskId(taskId);
  const file = taskFile(store, id);
  if (!existsSync(file)) throw new Error(`Task not found: ${id}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`Task ${id} is unreadable: ${(e as Error).message}`);
  }
  if (!isValidTaskRecord(parsed)) {
    throw new Error(`Task ${id} is malformed`);
  }
  return parsed;
}

export async function updateTask(
  store: WorkstreamStore,
  taskId: string,
  patch: Record<string, unknown>,
  by?: string,
): Promise<TaskRecord> {
  const id = safeTaskId(taskId);
  const file = taskFile(store, id);
  return withTaskLock(file, () => {
    const current = readTask(store, id);
    const next: TaskRecord = {
      ...current,
      links: [...current.links],
      status_history: [...current.status_history],
      ...(current.fields ? { fields: { ...current.fields } } : {}),
    };

    if (patch.title !== undefined) {
      if (typeof patch.title !== "string" || !patch.title.trim()) throw new Error("title must be a non-empty string");
      next.title = patch.title.trim();
    }

    if (patch.notes !== undefined) {
      if (patch.notes === null) delete next.notes;
      else if (typeof patch.notes === "string") next.notes = patch.notes;
      else throw new Error("notes must be a string or null");
    }

    const now = Date.now();
    if (patch.status !== undefined) {
      const nextStatus = parseStatus(patch.status);
      if (nextStatus !== current.status) {
        next.status = nextStatus;
        next.status_history.push({ status: nextStatus, at: now, ...(by ? { by } : {}) });
      }
    }

    if (patch.stage !== undefined) {
      if (patch.stage === null) delete next.stage;
      else if (typeof patch.stage === "string") {
        const trimmed = patch.stage.trim();
        if (trimmed) next.stage = trimmed;
        else delete next.stage;
      } else {
        throw new Error("stage must be a string or null");
      }
    }

    if (patch.fields !== undefined) {
      if (patch.fields === null) {
        delete next.fields;
      } else if (isPlain(patch.fields)) {
        const merged: Record<string, unknown> = { ...(next.fields ?? {}) };
        for (const [k, v] of Object.entries(patch.fields)) {
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        if (Object.keys(merged).length > 0) next.fields = merged;
        else delete next.fields;
      } else {
        throw new Error("fields must be a plain object or null");
      }
    }

    if (patch.links !== undefined) {
      if (!Array.isArray(patch.links)) throw new Error("links must be an array");
      const validated = patch.links.map(validateLink);
      next.links = dedupeLinks(next.links, validated);
    }

    next.updatedAt = Math.max(now, current.updatedAt);
    atomicJson(file, next);
    store.event("task_updated", { taskId: next.id, status: next.status });
    return next;
  });
}

export function deleteTask(store: WorkstreamStore, taskId: string): { deleted: true; id: string } {
  const id = safeTaskId(taskId);
  const dir = taskDir(store, id);
  if (!existsSync(dir)) throw new Error(`Task not found: ${id}`);
  rmSync(dir, { recursive: true, force: true });
  store.event("task_deleted", { taskId: id });
  return { deleted: true, id };
}

export function listTasks(store: WorkstreamStore, opts?: { statuses?: unknown }): ListTasksResult {
  let statusFilter: Set<TaskStatus> | undefined;
  if (opts?.statuses !== undefined) {
    if (!Array.isArray(opts.statuses)) throw new Error("statuses must be an array");
    statusFilter = new Set(opts.statuses.map((s) => parseStatus(s)));
  }

  const root = tasksRoot(store);
  if (!existsSync(root)) return { tasks: [], unreadable: [] };

  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return { tasks: [], unreadable: [] };
  }

  const tasks: TaskRecord[] = [];
  const unreadable: string[] = [];

  for (const entry of entries) {
    const dir = join(root, entry);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const file = join(dir, "task.json");
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!isValidTaskRecord(parsed)) {
        unreadable.push(entry);
        continue;
      }
      if (!statusFilter || statusFilter.has(parsed.status)) {
        tasks.push(parsed);
      }
    } catch {
      unreadable.push(entry);
    }
  }

  tasks.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  unreadable.sort();
  return { tasks, unreadable };
}

export function formatTaskPromptContext(task: TaskRecord): string {
  const lines: string[] = [
    `Assigned Workstream Task (${task.id}):`,
    `- Title: ${task.title}`,
    `- Status: ${task.status}`,
  ];
  if (task.stage) lines.push(`- Stage: ${task.stage}`);
  if (task.notes) lines.push(`- Notes: ${task.notes}`);
  if (task.fields && Object.keys(task.fields).length > 0) {
    lines.push(`- Fields: ${JSON.stringify(task.fields)}`);
  }
  if (task.links.length > 0) {
    lines.push(`- Links: ${JSON.stringify(task.links)}`);
  }
  return lines.join("\n");
}
