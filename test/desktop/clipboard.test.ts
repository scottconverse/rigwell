import { describe, expect, test } from "bun:test";
import { copyText } from "../../desktop/renderer/lib/clipboard.ts";

describe("copyText", () => {
  test("writes through the app bridge and resolves when it succeeds", async () => {
    const written: string[] = [];
    await copyText("hello", { clipboard: { async writeText(t: string) { written.push(t); } } });
    expect(written).toEqual(["hello"]);
  });

  test("rejects with the bridge's error when the copy fails", async () => {
    const source = { clipboard: { async writeText() { throw new Error("clipboard unavailable"); } } };
    await expect(copyText("hello", source)).rejects.toThrow("clipboard unavailable");
  });

  test("rejects when there is no clipboard at all", async () => {
    await expect(copyText("hello", {})).rejects.toThrow("Copy is not available here");
  });

  test("rejects anything that is not text", async () => {
    const source = { clipboard: { async writeText() {} } };
    await expect(copyText(42 as unknown as string, source)).rejects.toThrow("Nothing to copy");
  });
});
