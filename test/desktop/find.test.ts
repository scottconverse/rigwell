import { describe, expect, test } from "bun:test";
import { countLabel, findMatches, stepIndex } from "../../desktop/renderer/lib/find.ts";

describe("find in chat", () => {
  test("an empty query finds nothing", () => {
    expect(findMatches("hello", "")).toEqual([]);
  });

  test("matches are found with their positions, left to right", () => {
    expect(findMatches("one two one too one", "one")).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
      { start: 16, end: 19 },
    ]);
  });

  test("search is case-insensitive and reports the original text positions", () => {
    expect(findMatches("Needle and NEEDLE", "needle")).toEqual([
      { start: 0, end: 6 },
      { start: 11, end: 17 },
    ]);
  });

  test("matches do not overlap", () => {
    expect(findMatches("aaaa", "aa")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  test("no match", () => {
    expect(findMatches("hello", "zzz")).toEqual([]);
  });

  test("next and previous wrap around", () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(1, 3, -1)).toBe(0);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });

  test("count label", () => {
    expect(countLabel(0, 3)).toBe("1 of 3");
    expect(countLabel(2, 3)).toBe("3 of 3");
    expect(countLabel(0, 0)).toBe("0 of 0");
  });
});
