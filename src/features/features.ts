import { FEATURES, parseFeatures, type FeatureId } from "./config.ts";
import { loadSettings } from "../storage/settings.ts";
import { rigwellHome } from "../storage/paths.ts";

function settings() { return loadSettings({ cwd: rigwellHome(), trusted: false }).settings; }
const DEFAULT_ON: Record<FeatureId, boolean> = { script_subagents: false, nested_workstreams: false, agent_memory: true };
export function featureEnabled(id: FeatureId, legacyOptIn = false) {
  const s = settings(), configured = parseFeatures(s.features)[id];
  if (configured !== undefined) return configured;
  if (id === "agent_memory" && s.memory?.enabled === false) return false;
  return legacyOptIn || DEFAULT_ON[id];
}
export function readFeatures() {
  const s = settings(), configured = parseFeatures(s.features);
  const legacy: Record<FeatureId, boolean> = {
    script_subagents: s.allowSubagentsInScripts === true,
    nested_workstreams: (s.workstreams as any)?.allowNestedSpawn === true,
    agent_memory: s.memory?.enabled === true,
  };
  const legacyOff: Partial<Record<FeatureId, boolean>> = { agent_memory: s.memory?.enabled === false };
  return { configured, features: FEATURES.map((f) => {
    const enabled = configured[f.id] ?? (legacyOff[f.id] ? false : legacy[f.id] || DEFAULT_ON[f.id]);
    const source = configured[f.id] !== undefined ? "features map" : legacyOff[f.id] ? "legacy opt-out" : legacy[f.id] ? "legacy opt-in" : DEFAULT_ON[f.id] ? "default on" : "default off";
    return { ...f, enabled, source };
  }) };
}
export const featureMethods = { get_features: () => readFeatures() };
