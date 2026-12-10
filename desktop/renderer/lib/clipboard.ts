// One copy path for the whole renderer: the preload bridge's Electron clipboard when the app window
// has it (the app page denies navigator.clipboard), the browser clipboard otherwise (phone/web).
// Every copy resolves only when the text reached the clipboard, and rejects when it did not.

export interface ClipboardSource {
  clipboard?: { writeText(text: string): Promise<void> } | undefined;
}

function source(): ClipboardSource | undefined {
  const g = globalThis as { rigwell?: ClipboardSource; navigator?: ClipboardSource };
  if (g.rigwell?.clipboard?.writeText) return g.rigwell;
  if (g.navigator?.clipboard?.writeText) return g.navigator;
  return undefined;
}

/** Copies text to the system clipboard. Throws when it could not be copied. */
export async function copyText(text: string, from: ClipboardSource | undefined = source()): Promise<void> {
  if (typeof text !== "string") throw new Error("Nothing to copy");
  const write = from?.clipboard?.writeText;
  if (!write) throw new Error("Copy is not available here");
  await write.call(from!.clipboard, text);
}
