// Shared memory types. Kept separate from the session implementation so tools
// and the session can depend on the shape without a runtime cycle.
import type { Tool } from "../core/types.ts";
import type { ProjectIdentity } from "./project.ts";
import type { MemoryBlockScope } from "./index.ts";

export interface MemorySettings {
  enabled?: boolean;
  location?: "central";
  indexMaxChars?: number;
  maxNoteBytes?: number;
  maxNotes?: number;
  /** When true, a completed writable turn appends a low-confidence capture note. Default false. */
  autoCapture?: boolean;
  automations?: boolean;
  sync?: boolean;
}

export interface MemoryScopeSpec {
  scope: MemoryBlockScope;
  label: string;
  root: string;
  trashRoot: string;
  /** True when this scope is a repository project (sources resolve against the repo root). */
  sourceBase: string;
  fallbackSourceBase?: string;
  /** The primary session may write; subagents and workers are read-only by default. */
  write: boolean;
}

export interface MemoryAccess {
  readonly project: ProjectIdentity;
  readonly scopes: MemoryScopeSpec[];
  readonly settings: MemorySettings;
}

export interface MemorySession extends MemoryAccess {
  readonly enabled: true;
  /** Bounded index blocks; query ranks notes by relevance when provided. */
  blocks(query?: string): string[];
  /** Rebuilds the index from disk and returns the new blocks. */
  refresh(query?: string): string[];
  /** Adds or replaces an extra workstream or mission scope for this session. */
  addScope(scope: MemoryScopeSpec): void;
  tools(opts: { readOnly: boolean; isChild: boolean }): Tool[];
  status(): { projectId: string; projectName: string; notes: number; indexChars: number; truncated?: boolean };
}

export interface MemorySessionOptions {
  cwd: string;
  sessionId: string;
  enabled: boolean;
  projectTrusted?: boolean;
  settings?: MemorySettings;
  /** Future workstream and mission scopes; the project scope is always first. */
  extraScopes?: Omit<MemoryScopeSpec, "write">[];
}
