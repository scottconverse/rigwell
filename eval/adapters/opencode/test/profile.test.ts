import { describe, expect, test } from "bun:test";
import { buildConfig } from "../src/profile";
import type { Profile } from "../src/profile";

const profile: Profile = {
  providerID: "ollama",
  baseURL: "http://127.0.0.1:11434/v1",
  model: "test-model",
  contextLimit: 8192,
  maxOutputTokens: 512,
  permissions: [{ action: "*", resource: "*", effect: "allow" }],
};

describe("profile", () => {
  test("removes the SDK's builtin skill plugins", () => {
    const config = buildConfig(profile, "high");
    expect(config.plugins).toEqual(["-opencode.skill", "-opencode.browser"]);
    expect(config.skills).toEqual([]);
  });
});
