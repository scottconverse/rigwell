// Ollama model pull/update jobs: /api/pull request, streamed progress, failure and cancellation.
import { describe, expect, test } from "bun:test";
import { OllamaPull } from "../../src/model-setup/core/ollama-pull.ts";

const encoder = new TextEncoder();
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(check: () => boolean, label: string, timeoutMs = 1000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await tick();
  }
}

function streamResponse(stream: ReadableStream<Uint8Array>, status = 200, statusText = "OK") {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: () => "application/x-ndjson" },
    body: stream,
    json: async () => ({}),
    text: async () => "",
  } as any;
}

describe("Ollama model pull and update", () => {
  test("POSTs /api/pull and reports streamed progress through done", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const calls: { url: string; init: any }[] = [];
    const pull = new OllamaPull({
      fetchFn: async (url, init) => {
        calls.push({ url, init });
        return streamResponse(stream);
      },
    });
    const started = pull.start("http://127.0.0.1:11434/v1/", "fake-model:latest");
    expect(started).toMatchObject({
      id: 1, baseUrl: "http://127.0.0.1:11434/v1", model: "fake-model:latest", status: "starting",
    });
    await waitFor(() => calls.length === 1, "the pull request");
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/api/pull");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ name: "fake-model:latest", stream: true });

    controller.enqueue(encoder.encode(JSON.stringify({ status: "pulling manifest" }) + "\n"));
    controller.enqueue(encoder.encode(JSON.stringify({ status: "downloading", completed: 50, total: 200 }) + "\n"));
    await waitFor(() => pull.poll(1)?.completed === 50, "download progress");
    expect(pull.poll(1)).toMatchObject({ status: "running", detail: "downloading", completed: 50, total: 200 });

    controller.enqueue(encoder.encode(JSON.stringify({ status: "success" }) + "\n"));
    controller.close();
    await waitFor(() => pull.poll(1)?.status === "done", "pull completion");
    expect(pull.poll(1)).toMatchObject({ status: "done", detail: "Model pulled successfully." });
  });

  test("reports an Ollama pull error line as failed", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(JSON.stringify({ error: "model 'missing:tag' not found" }) + "\n"));
        c.close();
      },
    });
    const pull = new OllamaPull({ fetchFn: async () => streamResponse(stream) });
    pull.start("http://127.0.0.1:11434/v1", "missing:tag");
    await waitFor(() => pull.poll(1)?.status === "failed", "pull failure");
    expect(pull.poll(1)).toMatchObject({ status: "failed", detail: "model 'missing:tag' not found" });
  });

  test("reports a non-OK HTTP response as failed", async () => {
    const pull = new OllamaPull({
      fetchFn: async () => ({
        ok: false, status: 500, statusText: "Internal Server Error", headers: { get: () => null },
        body: null, json: async () => ({}), text: async () => "ollama exploded",
      }) as any,
    });
    pull.start("http://127.0.0.1:11434/v1", "broken:latest");
    await waitFor(() => pull.poll(1)?.status === "failed", "HTTP failure");
    expect(pull.poll(1)).toMatchObject({ status: "failed", detail: "ollama exploded" });
  });

  test("cancel aborts the request and marks the job cancelled", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    let signal: AbortSignal | undefined;
    const pull = new OllamaPull({
      fetchFn: async (_url, init) => {
        signal = init?.signal as AbortSignal;
        return streamResponse(stream);
      },
    });
    pull.start("http://127.0.0.1:11434/v1", "large:latest");
    await waitFor(() => !!signal, "the request");
    const stopped = pull.cancel(1);
    expect(stopped).toMatchObject({ status: "cancelled", detail: "" });
    expect(signal?.aborted).toBe(true);
    await waitFor(() => cancelled, "the stream cancel");
    expect(pull.poll(99)).toBeNull();
  });
});
