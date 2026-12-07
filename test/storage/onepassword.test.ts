import { afterEach, describe, expect, test } from "bun:test";
import { clearOnePasswordCache, isOnePasswordRef, lookupOnePasswordSecret } from "../../src/storage/onepassword.ts";

afterEach(() => clearOnePasswordCache());

describe("clean-room 1Password op:// secret resolver", () => {
  test("validates op:// reference format strictly", () => {
    expect(isOnePasswordRef("op://Dev/Anthropic/api-key")).toBe(true);
    expect(isOnePasswordRef("op://Private/GitHub/section/token")).toBe(true);
    expect(isOnePasswordRef("op://only-vault")).toBe(false);
    expect(isOnePasswordRef("op://Vault/Item")).toBe(false);
    expect(isOnePasswordRef("op://Vault/Item/field --flag")).toBe(false);
    expect(isOnePasswordRef("keychain:my-key")).toBe(false);
  });

  test("resolves secret via op read and caches within TTL", () => {
    let calls = 0;
    let clock = 1_000;
    const deps = {
      has: () => true,
      now: () => clock,
      ttlMs: 30_000,
      run: (cmd: string[]) => {
        calls++;
        expect(cmd).toEqual(["op", "read", "op://Dev/Anthropic/credential", "--no-newline"]);
        return { code: 0, stdout: "sk-ant-test-secret\n" };
      },
    };
    expect(lookupOnePasswordSecret("op://Dev/Anthropic/credential", deps)).toBe("sk-ant-test-secret");
    expect(calls).toBe(1);

    // Cached hit within TTL
    clock += 10_000;
    expect(lookupOnePasswordSecret("op://Dev/Anthropic/credential", deps)).toBe("sk-ant-test-secret");
    expect(calls).toBe(1);

    // Expired after TTL
    clock += 30_000;
    expect(lookupOnePasswordSecret("op://Dev/Anthropic/credential", deps)).toBe("sk-ant-test-secret");
    expect(calls).toBe(2);
  });

  test("returns undefined when op CLI is missing or fails", () => {
    expect(lookupOnePasswordSecret("op://Dev/Anthropic/credential", { has: () => false })).toBeUndefined();
    expect(
      lookupOnePasswordSecret("op://Dev/Anthropic/credential", {
        has: () => true,
        run: () => ({ code: 1, stdout: "" }),
      }),
    ).toBeUndefined();
  });
});
