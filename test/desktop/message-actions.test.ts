import { describe, expect, test } from "bun:test";
import { cutAtPrompt, messageIdOfItem, rewindSummary } from "../../desktop/renderer/lib/message-actions.ts";
import type { Item } from "../../desktop/renderer/lib/transcript.ts";

const user = (messageId: string): Item => ({ kind: "user", id: `${messageId}:0`, text: messageId });
const reply = (messageId: string): Item => ({ kind: "assistant", id: `${messageId}:1`, text: messageId });

describe("message actions", () => {
  test("a user item id gives back the message id", () => {
    expect(messageIdOfItem("m1:0")).toBe("m1");
    expect(messageIdOfItem("9f4a-1234:2")).toBe("9f4a-1234");
    expect(messageIdOfItem("no-index")).toBe("no-index");
  });

  test("rewind cuts at the user message, keeping the ones before it", () => {
    const items = [user("a"), reply("a"), user("b"), reply("b"), user("c"), reply("c")];
    expect(cutAtPrompt(items, "b").map((i) => i.id)).toEqual(["a:0", "a:1"]);
    expect(cutAtPrompt(items, "c").map((i) => i.id)).toEqual(["a:0", "a:1", "b:0", "b:1"]);
  });

  test("an unknown message changes nothing", () => {
    const items = [user("a"), reply("a")];
    expect(cutAtPrompt(items, "zz")).toBe(items);
  });

  test("the rewind toast counts messages and restored files", () => {
    expect(rewindSummary({ removedCount: 0, restoredFiles: [] })).toBe("0 messages removed.");
    expect(rewindSummary({ removedCount: 1, restoredFiles: [] })).toBe("1 message removed.");
    expect(rewindSummary({ removedCount: 4, restoredFiles: ["/a.ts"] })).toBe("4 messages removed; 1 file restored.");
    expect(rewindSummary({ removedCount: 2, restoredFiles: ["/a.ts", "/b.ts"] })).toBe("2 messages removed; 2 files restored.");
  });
});
