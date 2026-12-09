// The waiting list: every queue change reaches the views, and a message is never in neither place.
import { expect, test } from "bun:test";
import { call, makeStubSession, text } from "./helpers.ts";
import { mergeQueued } from "../../desktop/renderer/lib/queued.ts";

const lists = (notes: any[]) => notes.filter((n) => n.type === "queued_messages_changed");
const ids = (n: any) => n.queuedMessages.map((m: any) => m.messageId);

function gated() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { gate, open };
}

test("a message sent during a turn waits, then is delivered once with its stored text", async () => {
  const notes: any[] = [];
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); }, { notes });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("second", "m2");
  expect(s.session.queuedMessages().map((m) => m.messageId)).toEqual(["m2"]);
  expect(ids(lists(notes).at(-1))).toEqual(["m2"]);
  g.open();
  await s.session.settled();
  const delivered = lists(notes).filter((n) => n.delivered?.id === "m2");
  expect(delivered.length).toBe(1);
  expect(ids(delivered[0])).toEqual([]);
  expect(s.session.queuedMessages()).toEqual([]);
});

test("a message stays in the list until the transcript write finishes", async () => {
  const notes: any[] = [];
  const g = gated();
  const s = makeStubSession(() => text("ok"), {
    notes,
    beforeTurn: async () => { await g.gate; return () => {}; },
  });
  s.session.addUserMessage("held", "m1");
  await Bun.sleep(10);
  expect(s.session.queuedMessages().map((m) => m.messageId)).toEqual(["m1"]);
  g.open();
  await s.session.settled();
  expect(s.session.queuedMessages()).toEqual([]);
});

test("interrupt with discard clears the list; a plain interrupt keeps it", async () => {
  const notes: any[] = [];
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); }, { notes });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("keep", "m2");
  s.session.interrupt();
  expect(s.session.queuedMessages().map((m) => m.messageId)).toContain("m2");
  s.session.interrupt(true);
  expect(s.session.queuedMessages().map((m) => m.messageId)).not.toContain("m2");
  expect(ids(lists(notes).at(-1))).not.toContain("m2");
  g.open();
  await s.session.settled();
});

test("two views get the same list", async () => {
  const notes: any[] = [];
  const second: any[] = [];
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); }, { notes });
  s.session.subscribeNotifications((n) => { second.push(n); });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("second", "m2");
  g.open();
  await s.session.settled();
  expect(lists(second).map(ids)).toEqual(lists(notes).map(ids));
});

test("a removed waiting message is gone from every list and never reaches the model", async () => {
  const notes: any[] = [];
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); }, { notes });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("DROP-ME", "m2");
  s.session.addUserMessage("keep", "m3");
  expect(s.session.removeQueued("m2")?.text).toBe("DROP-ME");
  expect(s.session.queuedMessages().map((m) => m.messageId)).toEqual(["m3"]);
  expect(ids(lists(notes).at(-1))).toEqual(["m3"]);
  g.open();
  await s.session.settled();
  expect(JSON.stringify(s.requests.map((r) => r.messages))).not.toContain("DROP-ME");
  expect(JSON.stringify(s.requests.map((r) => r.messages))).toContain("keep");
});

test("Steer now delivers a queued message after the next tool batch, with its attachments flagged", async () => {
  const notes: any[] = [];
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) { await g.gate; return call("Read", { path: "a.txt" }); } return text("ok"); }, { notes });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("LATE", "m2");
  s.session.addUserMessage("ATTACH-ONLY-TEXT", "m3", undefined, { content: [{ type: "text", text: "ATTACH-ONLY-TEXT" }, { type: "image", mediaType: "image/png", data: "AA==" }] });
  const last = lists(notes).at(-1).queuedMessages;
  expect(last.find((m: any) => m.messageId === "m2").steer).toBeUndefined();
  expect(last.find((m: any) => m.messageId === "m3").hasAttachments).toBe(true);
  expect(s.session.steerQueued("m2")).toBe(true);
  const after = lists(notes).at(-1).queuedMessages;
  expect(after.find((m: any) => m.messageId === "m2").steer).toBe(true);
  g.open();
  await s.session.settled();
  // The steered message is in the same turn, right after the tool result; the rest waits for the next turn.
  expect(JSON.stringify(s.requests[1].messages)).toContain("LATE");
  expect(JSON.stringify(s.requests[1].messages)).not.toContain("ATTACH-ONLY-TEXT");
  expect(JSON.stringify(s.requests[2].messages)).toContain("ATTACH-ONLY-TEXT");
});

test("an unknown waiting message cannot be removed or steered", async () => {
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); });
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  expect(s.session.removeQueued("nope")).toBeUndefined();
  expect(s.session.steerQueued("nope")).toBe(false);
  g.open();
  await s.session.settled();
});

test("a steered message stays in the list once its turn ends", async () => {
  const g = gated();
  const s = makeStubSession(async (_r, i) => { if (i === 0) await g.gate; return text("ok"); }, {});
  s.session.addUserMessage("first", "m1");
  await Bun.sleep(10);
  s.session.addUserMessage("LATE", "m2");
  expect(s.session.steerQueued("m2")).toBe(true);
  // A steer message already in the steering list is still accepted.
  expect(s.session.steerQueued("m2")).toBe(true);
  g.open();
  await s.session.settled();
  expect(s.session.queuedMessages()).toEqual([]);
});

test("the view keeps an unanswered message, drops a delivered one, and keeps attachment names", () => {
  const shown = new Map([["a", "hello\n[Attached: x.png]"]]);
  expect(mergeQueued([], [], new Map([["a", "hello\n[Attached: x.png]"]]), shown)).toEqual([{ messageId: "a", text: "hello\n[Attached: x.png]", local: true }]);
  expect(mergeQueued([], [{ messageId: "a", text: "hello" }], new Map(), shown)).toEqual([{ messageId: "a", text: "hello\n[Attached: x.png]" }]);
  expect(mergeQueued([{ kind: "user", id: "a:0", text: "hello" }], [{ messageId: "a", text: "hello" }], new Map([["a", "hello"]]), shown)).toEqual([]);
});

test("the view keeps hasAttachments and steer, and marks unacknowledged messages local", () => {
  const list = mergeQueued([], [{ messageId: "a", text: "hello", hasAttachments: true }, { messageId: "b", text: "later", steer: true }], new Map([["c", "fresh"]]), new Map());
  expect(list).toEqual([
    { messageId: "a", text: "hello", hasAttachments: true },
    { messageId: "b", text: "later", steer: true },
    { messageId: "c", text: "fresh", local: true },
  ]);
});
