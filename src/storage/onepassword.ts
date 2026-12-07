// Clean-room 1Password CLI (`op://`) read-only secret resolver with short in-memory TTL cache.
// Never writes or enumerates vaults; validates strict `op://vault/item/field` format before invoking `op`.
import { spawnRunner, type CommandRunner } from "./credentials.ts";

export const OP_PREFIX = "op://";
const OP_REF_RE = /^op:\/\/[^/\s]+\/[^/\s]+(\/[^/\s]+)+$/;
const DEFAULT_TTL_MS = 60_000;

export interface OnePasswordDeps {
  run?: CommandRunner;
  has?: () => boolean;
  now?: () => number;
  ttlMs?: number;
}

const cache = new Map<string, { value: string; expiresAt: number }>();

/** Strict check for a valid 1Password secret reference (`op://Vault/Item/field`). */
export function isOnePasswordRef(value: string): boolean {
  return value.startsWith(OP_PREFIX) && OP_REF_RE.test(value);
}

/** Clear the in-memory 1Password resolution cache (used in tests and credential rotation). */
export function clearOnePasswordCache(): void {
  cache.clear();
}

/** Resolve an `op://` secret via the 1Password CLI (`op read <ref> --no-newline`). Returns undefined on failure. */
export function lookupOnePasswordSecret(ref: string, deps: OnePasswordDeps = {}): string | undefined {
  const trimmed = ref.trim();
  if (!isOnePasswordRef(trimmed)) return undefined;
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  const cached = cache.get(trimmed);
  if (cached && cached.expiresAt > now()) return cached.value;

  const has = deps.has ?? (() => !!Bun.which("op"));
  if (!has()) return undefined;
  const run = deps.run ?? spawnRunner;
  const r = run(["op", "read", trimmed, "--no-newline"]);
  if (r.code !== 0) return undefined;
  const secret = r.stdout.replace(/\r?\n$/, "");
  if (!secret) return undefined;
  if (ttlMs > 0) cache.set(trimmed, { value: secret, expiresAt: now() + ttlMs });
  return secret;
}
