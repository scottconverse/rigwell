// Starts the in-process OpenCode host with isolated configuration and data.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostClient } from "./types";
import type { OpenCodeConfig, Profile } from "./profile";

export type Host = {
  client: HostClient;
  root: string;
  close(): Promise<void>;
};

export type HostOptions = {
  config: OpenCodeConfig;
  dataDir: string;
};

/**
 * Sets the XDG roots before the SDK is imported. OpenCode resolves its global
 * directories from these variables once, at module load.
 */
export function prepareDataDirs(dataDir: string): void {
  const data = join(dataDir, "data");
  const config = join(dataDir, "config");
  const state = join(dataDir, "state");
  const cache = join(dataDir, "cache");
  for (const dir of [data, config, state, cache]) mkdirSync(dir, { recursive: true });
  process.env.XDG_DATA_HOME = data;
  process.env.XDG_CONFIG_HOME = config;
  process.env.XDG_STATE_HOME = state;
  process.env.XDG_CACHE_HOME = cache;
}

export async function createHost(profile: Profile, options: HostOptions): Promise<Host> {
  prepareDataDirs(options.dataDir);
  const configPath = join(options.dataDir, "opencode.json");
  writeFileSync(configPath, JSON.stringify(options.config, null, 2));
  const databasePath = join(options.dataDir, "state", "opencode.db");
  const sdkPath = process.env.RIGWELL_OPENCODE_SDK_MODULE || "@opencode/sdk";
  const sdk = (await import(sdkPath)) as {
    OpenCode: { create(options?: Record<string, unknown>): Promise<unknown> };
  };
  const opencode = (await sdk.OpenCode.create({
    app: { name: "rigwell-eval-adapter", version: "0.1.0" },
    database: { path: databasePath },
    events: { persist: false },
    pty: { handoff: undefined },
    config: { file: configPath, project: false, claude: false },
    instructions: { claude: false },
    models: { fetch: false, snapshot: false },
  })) as HostClient;
  return {
    client: opencode,
    root: options.dataDir,
    async close() {
      await opencode.close();
    },
  };
}
