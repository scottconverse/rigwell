// The right-click menu for text and text boxes. Electron has no default menu, so the main process builds one from
// the context-menu params. A renderer that calls preventDefault() on its DOM contextmenu event (the sidebar) stops
// this from firing, so the two menus never clash.
import type { MenuItemConstructorOptions } from "electron";

export interface TextMenuEditFlags {
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
}

export interface TextMenuParams {
  isEditable: boolean;
  selectionText: string;
  editFlags: TextMenuEditFlags;
}

/** Cut / Copy / Paste / Select all for a text box, Copy alone for selected text, nothing for plain background. */
export function textMenuItems(params: TextMenuParams): MenuItemConstructorOptions[] {
  const { isEditable, editFlags } = params;
  const hasSelection = params.selectionText.trim().length > 0;
  if (isEditable) {
    return [
      { role: "cut", enabled: editFlags.canCut },
      { role: "copy", enabled: editFlags.canCopy },
      { role: "paste", enabled: editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", enabled: editFlags.canSelectAll },
    ];
  }
  if (hasSelection) return [{ role: "copy", enabled: editFlags.canCopy }];
  return [];
}
