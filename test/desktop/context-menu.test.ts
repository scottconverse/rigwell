import { describe, expect, test } from "bun:test";
import { textMenuItems } from "../../desktop/main/context-menu.ts";

const flags = (over: Partial<{ canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }> = {}) => ({
  canCut: true, canCopy: true, canPaste: true, canSelectAll: true, ...over,
});

describe("textMenuItems", () => {
  test("an editable text box gets Cut, Copy, Paste, a separator and Select all", () => {
    const items = textMenuItems({ isEditable: true, selectionText: "", editFlags: flags() });
    expect(items.map((i) => i.role ?? i.type)).toEqual(["cut", "copy", "paste", "separator", "selectAll"]);
    expect(items.every((i) => i.type === "separator" || i.enabled === true)).toBe(true);
  });

  test("paste is disabled when the clipboard cannot paste", () => {
    const items = textMenuItems({ isEditable: true, selectionText: "abc", editFlags: flags({ canPaste: false }) });
    expect(items.find((i) => i.role === "paste")?.enabled).toBe(false);
  });

  test("selected text in a non-editable area gets Copy only", () => {
    const items = textMenuItems({ isEditable: false, selectionText: "some words", editFlags: flags() });
    expect(items).toEqual([{ role: "copy", enabled: true }]);
  });

  test("nothing to act on gives an empty list", () => {
    expect(textMenuItems({ isEditable: false, selectionText: "", editFlags: flags({ canCopy: false }) })).toEqual([]);
    expect(textMenuItems({ isEditable: false, selectionText: "   ", editFlags: flags() })).toEqual([]);
  });
});
