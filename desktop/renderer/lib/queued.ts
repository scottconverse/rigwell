// The list of messages that wait for the agent. The service owns the order; this view keeps a just-sent message visible.
import type { Item } from "./transcript.ts";

export interface QueuedMessage {
  messageId: string;
  text: string;
  /** The message carries files; Edit can only put its text back. */
  hasAttachments?: boolean;
  /** The message is steering: the agent gets it after its current tool step. */
  steer?: boolean;
  /** Sent from this view; the service has not acknowledged it yet, so it has no buttons. */
  local?: boolean;
}
/** A message in the service's waiting list. */
export interface ServerQueuedMessage { messageId: string; text: string; hasAttachments?: boolean; steer?: boolean }
export type QueuePlacement = "end_of_turn" | "end_of_loop";

/** Merges the service list with messages the service has not acknowledged. A message already in the transcript never waits. */
export function mergeQueued(
  items: Item[],
  server: readonly ServerQueuedMessage[],
  unacknowledged: ReadonlyMap<string, string>,
  shown: ReadonlyMap<string, string>,
): QueuedMessage[] {
  const inTranscript = (id: string) => items.some((item) => item.id === `${id}:0`);
  const list: QueuedMessage[] = server
    .filter((m) => !inTranscript(m.messageId))
    .map((m) => ({
      messageId: m.messageId, text: shown.get(m.messageId) ?? m.text,
      ...(m.hasAttachments ? { hasAttachments: true } : {}), ...(m.steer ? { steer: true } : {}),
    }));
  for (const [messageId, text] of unacknowledged) {
    if (!inTranscript(messageId) && !list.some((m) => m.messageId === messageId)) list.push({ messageId, text, local: true });
  }
  return list;
}
