import { describe, expect, test } from "bun:test";
import { EMPTY_HISTORY, historyDown, historyUp, messageHistory } from "../../desktop/renderer/lib/input-history.ts";

const entries = ["first", "second", "third"];

describe("messageHistory", () => {
  test("keeps user messages oldest first and drops empty ones", () => {
    expect(messageHistory([
      { kind: "user", text: "one" },
      { kind: "assistant", text: "reply" },
      { kind: "tool" },
      { kind: "user", text: "  " },
      { kind: "user", text: "two" },
    ])).toEqual(["one", "two"]);
  });
});

describe("historyUp", () => {
  test("the first Up shows the newest message and keeps the draft", () => {
    const step = historyUp(entries, EMPTY_HISTORY, "half typed");
    expect(step).toEqual({ cursor: { index: 2, draft: "half typed" }, text: "third" });
  });

  test("further Up presses go back, and stop at the oldest", () => {
    let cursor = historyUp(entries, EMPTY_HISTORY, "")!.cursor;
    cursor = historyUp(entries, cursor, "third")!.cursor;
    expect(cursor.index).toBe(1);
    cursor = historyUp(entries, cursor, "second")!.cursor;
    expect(cursor.index).toBe(0);
    expect(historyUp(entries, cursor, "first")).toBeNull();
  });

  test("an empty list has no history", () => {
    expect(historyUp([], EMPTY_HISTORY, "draft")).toBeNull();
  });
});

describe("historyDown", () => {
  test("Down moves forward, then returns the draft after the newest", () => {
    let step = historyUp(entries, EMPTY_HISTORY, "draft text")!;
    step = historyUp(entries, step.cursor, step.text)!;
    step = historyDown(entries, step.cursor)!;
    expect(step).toEqual({ cursor: { index: 2, draft: "draft text" }, text: "third" });
    step = historyDown(entries, step.cursor)!;
    expect(step).toEqual({ cursor: { index: -1, draft: "draft text" }, text: "draft text" });
  });

  test("Down when not browsing leaves the text alone", () => {
    expect(historyDown(entries, EMPTY_HISTORY)).toBeNull();
  });
});

describe("a full round trip", () => {
  test("Up Up Down Down returns exactly what was typed", () => {
    let cursor = EMPTY_HISTORY;
    let text = "my draft";
    const up1 = historyUp(entries, cursor, text)!; cursor = up1.cursor; text = up1.text;
    expect(text).toBe("third");
    const up2 = historyUp(entries, cursor, text)!; cursor = up2.cursor; text = up2.text;
    expect(text).toBe("second");
    const down1 = historyDown(entries, cursor)!; cursor = down1.cursor; text = down1.text;
    expect(text).toBe("third");
    const down2 = historyDown(entries, cursor)!; cursor = down2.cursor; text = down2.text;
    expect(text).toBe("my draft");
    expect(cursor.index).toBe(-1);
  });
});
