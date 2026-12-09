import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prepareFeed } from "../../desktop/packaging/prepare-feed.ts";
import { checkRelease } from "../../desktop/packaging/check-release.ts";
import { loadPrivateKey } from "../../desktop/packaging/sign-update.ts";

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

function writeSums(dir: string) {
  const lines = readdirSync(dir).filter((n) => n !== "SHA256SUMS.txt").sort()
    .map((n) => `${createHash("sha256").update(readFileSync(join(dir, n))).digest("hex")}  ${n}`);
  writeFileSync(join(dir, "SHA256SUMS.txt"), lines.join("\n") + "\n");
}

/** A release folder like the real one: AppImage, deb, Windows files, feeds and sums. */
function release(signed: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "rigwell-check-release-"));
  const app = join(dir, "rigwell-1.0.0-x86_64.AppImage");
  writeFileSync(app, "appimage bytes");
  writeFileSync(join(dir, "rigwell-1.0.0-amd64.deb"), "deb bytes");
  writeFileSync(join(dir, "rigwell-setup-1.0.0-x64.exe"), "exe bytes");
  writeFileSync(join(dir, "latest.yml"), "version: 1.0.0\n");
  if (signed) {
    writeFileSync(app + ".sig", sign(null, readFileSync(app), keys.privateKey).toString("base64") + "\n");
    writeFileSync(join(dir, "latest-linux.yml"), JSON.stringify(prepareFeed("linux", "1.0.0", [app])));
  } else {
    // What 0.8.1 and 0.8.2 first shipped: the CI feed, with no signature.
    const data = readFileSync(app), sha512 = createHash("sha512").update(data).digest("base64");
    writeFileSync(join(dir, "latest-linux.yml"), JSON.stringify({ version: "1.0.0", files: [{ url: "rigwell-1.0.0-x86_64.AppImage", sha512, size: data.length }], path: "rigwell-1.0.0-x86_64.AppImage", sha512 }));
  }
  writeSums(dir);
  return { dir, app };
}

test("a signed release folder with complete SHA256SUMS passes", () => {
  expect(checkRelease(release(true).dir, publicKey)).toEqual([]);
});

test("an unsigned Linux feed (the 0.8.1/0.8.2 mistake) is refused", () => {
  const problems = checkRelease(release(false).dir, publicKey);
  expect(problems.some((p) => p.includes("has no signature"))).toBe(true);
});

test("a signature from another key, a changed .sig, or a changed AppImage is refused", () => {
  const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  const a = release(true);
  expect(checkRelease(a.dir, other).some((p) => p.includes("does not verify"))).toBe(true);

  const b = release(true);
  writeFileSync(b.app + ".sig", sign(null, Buffer.from("other bytes"), keys.privateKey).toString("base64"));
  writeSums(b.dir);
  expect(checkRelease(b.dir, publicKey).some((p) => p.includes(".sig is not the signature"))).toBe(true);

  const c = release(true);
  writeFileSync(c.app, "tampered appimage");
  writeSums(c.dir);
  const problems = checkRelease(c.dir, publicKey);
  expect(problems.some((p) => p.includes("feed sha512"))).toBe(true);
  expect(problems.some((p) => p.includes("does not verify"))).toBe(true);
});

test("SHA256SUMS must exist, be right, and list every file", () => {
  const a = release(true);
  writeFileSync(join(a.dir, "extra-notes.txt"), "not listed");
  expect(checkRelease(a.dir, publicKey)).toContain("SHA256SUMS.txt does not list extra-notes.txt.");

  const b = release(true);
  writeFileSync(join(b.dir, "latest.yml"), "version: 1.0.1\n");
  expect(checkRelease(b.dir, publicKey)).toContain("SHA256SUMS.txt: wrong hash for latest.yml.");

  const c = release(true);
  writeFileSync(join(c.dir, "SHA256SUMS.txt"), "");
  const empty = checkRelease(c.dir, publicKey);
  expect(empty.length).toBeGreaterThan(0);
});

test("sign-update loads a PEM key file and refuses credman off Windows", () => {
  const dir = mkdtempSync(join(tmpdir(), "rigwell-sign-key-"));
  const pem = join(dir, "update-private.pem");
  writeFileSync(pem, keys.privateKey.export({ type: "pkcs8", format: "pem" }));
  expect(loadPrivateKey(pem).asymmetricKeyType).toBe("ed25519");
  if (process.platform !== "win32") expect(() => loadPrivateKey("credman")).toThrow("only on Windows");
});
