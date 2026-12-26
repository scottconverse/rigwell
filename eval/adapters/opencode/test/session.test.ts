import { describe, expect, test } from "bun:test";
import { EvalSession } from "../src/session";
import type { AdapterIo } from "../src/protocol";
import { FakeHost, collectNotifications } from "./fake-host";

function capture(): { io: AdapterIo; writes: string[]; errors: string[] } {
  const writes: string[] = [];
  const errors: string[] = [];
  return {
    writes,
    errors,
    io: { write: (text) => writes.push(text), error: (text) => errors.push(text) },
  };
}

async function run(options: ConstructorParameters<typeof FakeHost>[0], prompt = "do the task") {
  const host = new FakeHost(options);
  const captured = capture();
  const session = new EvalSession({
    client: host.client,
    io: captured.io,
    sessionID: options?.sessionID ?? "ses_test",
  });
  session.start();
  const result = await session.runTurn(prompt);
  await session.stop();
  await host.client.close();
  return { result, host, captured, notifications: collectNotifications(captured.writes) };
}

describe("EvalSession", () => {
  test("forwards text and maps main-session usage", async () => {
    const { result, notifications } = await run({
      onPrompt: (emit, input) => {
        const sessionID = "ses_test";
        emit({ type: "session.usage.updated", data: { sessionID, tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 1 } } } });
        emit({ type: "session.text.delta", data: { sessionID, delta: "hello", assistantMessageID: "msg_a" } });
        emit({ type: "session.step.ended", data: { sessionID, finish: "stop" } });
        emit({ type: "session.execution.succeeded", data: { sessionID } });
        expect(input.id).toStartWith("msg_");
      },
    });
    expect(result.reason).toBe("completed");
    expect(result.cumulative).toEqual({ inputTokens: 11, cacheReadTokens: 3, cacheCreationTokens: 0, outputTokens: 7 });
    expect(notifications.find((n) => n.type === "assistant_text_delta")).toMatchObject({ textDelta: "hello" });
    expect(notifications.find((n) => n.type === "session_token_usage_changed")).toMatchObject({
      tokenUsage: { inputTokens: 11, cacheReadTokens: 3, cacheCreationTokens: 0, outputTokens: 7 },
    });
  });

  test("reports a model failure from the stored message", async () => {
    const { result, notifications } = await run({
      messageError: { name: "APIError", data: { status: 429, message: "slow down" } },
      onPrompt: (emit) => emit({ type: "session.execution.failed", data: { sessionID: "ses_test", error: { status: 429 } } }),
    });
    expect(result.reason).toBe("model_rate_limited");
  });

  test("rejects permission requests and reports the rejection", async () => {
    const { result, host } = await run({
      onPrompt: (emit) => {
        emit({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_test", action: "bash", resources: ["*"] } });
        emit({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } });
      },
    });
    expect(result.reason).toBe("permission_rejected");
    expect(host.replies).toEqual([{ sessionID: "ses_test", requestID: "per_1", decision: "reject", message: expect.any(String) }]);
  });

  test("cancels question forms without failing the turn", async () => {
    const { result, host } = await run({
      onPrompt: (emit) => {
        emit({ type: "form.created", data: { id: "frm_1", sessionID: "ses_test", metadata: { kind: "question" } } });
        emit({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } });
      },
    });
    expect(result.reason).toBe("completed");
    expect(host.cancelledForms[0]).toMatchObject({ sessionID: "ses_test", formID: "frm_1" });
  });

  test("counts subagent usage in the cumulative total but not as a main request", async () => {
    const { result, notifications, host } = await run({
      jobs: [
        [{ id: "job_1", kind: "subagent", sessionID: "ses_test", status: "running", time: { started: Date.now() } }],
        [],
      ],
      onPrompt: (emit) => {
        emit({ type: "session.usage.updated", data: { sessionID: "ses_test", tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } });
        emit({ type: "session.usage.updated", data: { sessionID: "ses_child", tokens: { input: 20, output: 8, reasoning: 2, cache: { read: 0, write: 0 } } } });
        emit({ type: "session.text.delta", data: { sessionID: "ses_child", delta: "subagent text" } });
        emit({ type: "session.step.ended", data: { sessionID: "ses_test", finish: "stop" } });
        emit({ type: "session.execution.succeeded", data: { sessionID: "ses_test" } });
      },
    });
    const usage = notifications.filter((n) => n.type === "session_token_usage_changed");
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ tokenUsage: { inputTokens: 10, outputTokens: 5 } });
    expect(notifications.filter((n) => n.type === "assistant_text_delta")).toHaveLength(0);
    expect(result.cumulative).toEqual({ inputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 15 });
    expect(host.prompts).toHaveLength(1);
  });

  test("stops its event stream without waiting for a stuck turn", async () => {
    const host = new FakeHost({ waitForever: true, onPrompt: () => undefined });
    const captured = capture();
    const session = new EvalSession({ client: host.client, io: captured.io, sessionID: "ses_test" });
    session.start();
    const turn = session.runTurn("hang");
    await Bun.sleep(20);
    await session.stop();
    expect(await Promise.race([session.stop().then(() => "stopped"), Bun.sleep(500).then(() => "timeout")])).toBe("stopped");
    void turn;
  });
});
