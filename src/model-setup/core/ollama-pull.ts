// Pull or update an Ollama model with `/api/pull`, with polled progress and cancellation.
import { defaultFetch, serverRoot, trimSlash, type BodyReaderLike, type FetchLike } from "./util.ts";

export type OllamaPullStatus = "starting" | "running" | "done" | "failed" | "cancelled";

export type OllamaPullState = {
  id: number;
  baseUrl: string;
  model: string;
  status: OllamaPullStatus;
  detail: string;
  completed?: number;
  total?: number;
};

export type OllamaPullOptions = {
  fetchFn?: FetchLike;
};

type PullJob = {
  state: OllamaPullState;
  controller: AbortController;
  reader?: BodyReaderLike;
  final: boolean;
};

export type OllamaPullLike = {
  start(baseUrl: string, model: string): Promise<OllamaPullState> | OllamaPullState;
  poll(id: number): OllamaPullState | null;
  cancel(id: number): OllamaPullState | null;
};

const MAX_FINISHED_JOBS = 50;
const ABORT_ERROR = "AbortError";

export class OllamaPull {
  private readonly fetchFn: FetchLike;
  private nextId = 0;
  private readonly jobs = new Map<number, PullJob>();

  constructor(options: OllamaPullOptions = {}) {
    this.fetchFn = options.fetchFn ?? defaultFetch;
  }

  start(baseUrl: string, model: string): OllamaPullState {
    const cleanUrl = trimSlash(baseUrl);
    const cleanModel = model.trim();
    const job: PullJob = {
      state: {
        id: ++this.nextId,
        baseUrl: cleanUrl,
        model: cleanModel,
        status: "starting",
        detail: "Starting the model pull…",
      },
      controller: new AbortController(),
      final: false,
    };
    this.jobs.set(job.state.id, job);
    this.trimFinished();
    void this.run(job);
    return this.snapshot(job);
  }

  poll(id: number): OllamaPullState | null {
    const job = this.jobs.get(id);
    return job ? this.snapshot(job) : null;
  }

  cancel(id: number): OllamaPullState | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (!job.final) {
      this.settle(job, "cancelled", "");
      job.controller.abort();
      void job.reader?.cancel(new Error("Model pull cancelled")).catch(() => undefined);
    }
    return this.snapshot(job);
  }

  private snapshot(job: PullJob): OllamaPullState {
    return { ...job.state };
  }

  private settle(job: PullJob, status: OllamaPullStatus, detail: string) {
    if (job.final) return;
    job.final = true;
    job.state = { ...job.state, status, detail };
  }

  private fail(job: PullJob, detail: string) {
    this.settle(job, "failed", detail || "The model pull failed.");
  }

  private trimFinished() {
    const finished = [...this.jobs.values()].filter((job) => job.final);
    for (let i = 0; i < finished.length - MAX_FINISHED_JOBS; i++) this.jobs.delete(finished[i]!.state.id);
  }

  private applyEvent(job: PullJob, event: unknown) {
    if (job.final) return;
    if (!event || typeof event !== "object") {
      this.fail(job, "Ollama sent an unexpected pull response.");
      return;
    }
    const row = event as { status?: unknown; error?: unknown; completed?: unknown; total?: unknown };
    if (typeof row.error === "string" && row.error.trim()) {
      this.fail(job, row.error.trim());
      return;
    }
    const completed = typeof row.completed === "number" && Number.isFinite(row.completed) && row.completed >= 0 ? row.completed : undefined;
    const total = typeof row.total === "number" && Number.isFinite(row.total) && row.total > 0 ? row.total : undefined;
    const status = typeof row.status === "string" ? row.status.trim() : "";
    if (status === "success") {
      job.state = { ...job.state, status: "done", detail: "Model pulled successfully.", ...(completed !== undefined ? { completed } : {}), ...(total !== undefined ? { total } : {}) };
      job.final = true;
      return;
    }
    job.state = {
      ...job.state,
      status: "running",
      detail: status || job.state.detail,
      ...(completed !== undefined ? { completed } : {}),
      ...(total !== undefined ? { total } : {}),
    };
  }

  private async run(job: PullJob) {
    const root = serverRoot(job.state.baseUrl);
    try {
      const res = await this.fetchFn(`${root}/api/pull`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson, application/json" },
        body: JSON.stringify({ name: job.state.model, stream: true }),
        signal: job.controller.signal,
        redirect: "error",
      });
      if (job.final) return;
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const detail = text.trim().slice(0, 400);
        this.fail(job, detail || `Ollama returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.`);
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        const body = await res.json().catch(() => null);
        this.applyEvent(job, body);
        if (!job.final) this.fail(job, "The model pull ended before Ollama reported success.");
        return;
      }
      job.reader = reader;
      const decoder = new TextDecoder();
      let buffer = "";
      const applyLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          this.fail(job, "Ollama sent an unexpected pull response.");
          return;
        }
        this.applyEvent(job, parsed);
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (job.final) return;
        if (done) break;
        if (!value || value.length === 0) continue;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          applyLine(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          if (job.final) return;
          newline = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) applyLine(buffer);
      if (!job.final) this.fail(job, "The model pull ended before Ollama reported success.");
    } catch (e) {
      if (job.final) return;
      const err = e as { name?: string; message?: string };
      if (err?.name === ABORT_ERROR || job.controller.signal.aborted) {
        this.settle(job, "cancelled", "");
      } else {
        this.fail(job, err?.message || "Could not reach Ollama.");
      }
    } finally {
      job.reader = undefined;
    }
  }
}
