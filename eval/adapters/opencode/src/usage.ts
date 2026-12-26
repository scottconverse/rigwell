// Maps OpenCode cumulative session usage into Rigwell's token vocabulary.

export type RigwellTokens = {
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
};

export type OpenCodeTokens = {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
};

export const ZERO_TOKENS: RigwellTokens = {
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
};

/**
 * OpenCode reports visible output and reasoning separately. Rigwell's chat adapter counts
 * completion tokens (which include reasoning) as output, so the two are added here.
 * Cache writes cost input tokens in both engines, so they are added to input.
 */
export function mapUsage(tokens: OpenCodeTokens): RigwellTokens {
  return {
    inputTokens: (tokens.input ?? 0) + (tokens.cache?.write ?? 0),
    cacheReadTokens: tokens.cache?.read ?? 0,
    cacheCreationTokens: 0,
    outputTokens: (tokens.output ?? 0) + (tokens.reasoning ?? 0),
  };
}

export function subtractTokens(current: RigwellTokens, previous: RigwellTokens): RigwellTokens {
  return {
    inputTokens: Math.max(0, current.inputTokens - previous.inputTokens),
    cacheReadTokens: Math.max(0, current.cacheReadTokens - previous.cacheReadTokens),
    cacheCreationTokens: Math.max(0, current.cacheCreationTokens - previous.cacheCreationTokens),
    outputTokens: Math.max(0, current.outputTokens - previous.outputTokens),
  };
}

export function addTokens(a: RigwellTokens, b: RigwellTokens): RigwellTokens {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}

export function isZeroTokens(tokens: RigwellTokens): boolean {
  return tokens.inputTokens === 0 && tokens.cacheReadTokens === 0 && tokens.cacheCreationTokens === 0 && tokens.outputTokens === 0;
}

type UsageEvent = {
  type: string;
  data?: { sessionID?: string; tokens?: OpenCodeTokens };
};

/** Tracks per-session cumulative usage and exposes each session's delta. */
export class UsageTracker {
  private previous = new Map<string, RigwellTokens>();
  private total = ZERO_TOKENS;

  update(event: UsageEvent): { sessionID: string; delta: RigwellTokens } | null {
    if (event.type !== "session.usage.updated" || !event.data?.tokens || !event.data.sessionID) return null;
    const sessionID = event.data.sessionID;
    const current = mapUsage(event.data.tokens);
    const previous = this.previous.get(sessionID) ?? ZERO_TOKENS;
    this.previous.set(sessionID, current);
    const delta = subtractTokens(current, previous);
    if (isZeroTokens(delta)) return null;
    this.total = addTokens(this.total, delta);
    return { sessionID, delta };
  }

  cumulative(): RigwellTokens {
    return { ...this.total };
  }
}
