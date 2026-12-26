// The subset of the OpenCode SDK interface the adapter uses. Tests provide fakes.

export type HostEvent = {
  type: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
};

export type HostMessage = {
  id: string;
  role?: string;
  error?: { name?: string; message?: string; data?: unknown };
  time?: { created?: number; completed?: number };
  [key: string]: unknown;
};

export type HostJob = {
  id: string;
  kind: string;
  sessionID: string;
  status: "running" | "completed" | "error" | "cancelled";
  time?: { started?: number; completed?: number };
  [key: string]: unknown;
};

export type HostClient = {
  sessions: {
    create(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    prompt(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    form: { cancel(input: Record<string, unknown>): Promise<unknown> };
  };
  events: {
    subscribe(options?: Record<string, unknown>): AsyncIterable<HostEvent>;
  };
  experimental: {
    session: { wait(input: Record<string, unknown>): Promise<unknown> };
    job: { list(input: Record<string, unknown>): Promise<HostJob[]> };
  };
  permission: { reply(input: Record<string, unknown>): Promise<unknown> };
  message: { list(input: Record<string, unknown>): Promise<{ data: HostMessage[]; cursor?: unknown }> };
  close(): Promise<void>;
};
