// Pre-publish guard for a release folder. Run it on the exact files you are about to upload. No upload.
//   bun desktop/packaging/check-release.ts <release dir>
// It refuses (exit 1) when:
//   - a Linux artifact (.AppImage / .tar.gz) has no signed entry in latest-linux.yml, or its signature does not verify
//     against the public key the app embeds (LINUX_UPDATE_PUBLIC_KEY), or its .sig file is missing or different;
//   - a feed entry's size or sha512 does not match the file;
//   - SHA256SUMS.txt is missing, lists a wrong hash, or leaves out a file in the folder.
// 0.8.1 and 0.8.2 first shipped an unsigned Linux feed, so Linux in-app updates were refused. This guard stops that.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { LINUX_UPDATE_PUBLIC_KEY } from "../main/release-config.ts";
import { parsePublicKey, verifySignature } from "../main/update-verify.ts";

const LINUX_ARTIFACT = /\.(AppImage|tar\.gz)$/;

interface FeedFile { url?: unknown; sha512?: unknown; size?: unknown; signature?: unknown }

/** Returns a list of problems. An empty list means the folder is safe to publish. */
export function checkRelease(dir: string, publicKey: string = LINUX_UPDATE_PUBLIC_KEY): string[] {
  const problems: string[] = [];
  const names = readdirSync(dir).filter((n) => lstatSync(join(dir, n)).isFile()).sort();
  const read = (n: string) => readFileSync(join(dir, n));

  const linuxArtifacts = names.filter((n) => LINUX_ARTIFACT.test(n));
  if (linuxArtifacts.length) {
    if (!names.includes("latest-linux.yml")) problems.push("latest-linux.yml is missing, but the folder has Linux artifacts.");
    else {
      const key = parsePublicKey(publicKey);
      let feed: { files?: unknown; path?: unknown; sha512?: unknown } = {};
      try { feed = (load(read("latest-linux.yml").toString("utf8")) ?? {}) as typeof feed; } catch (e) { problems.push(`latest-linux.yml does not parse: ${(e as Error).message}`); }
      const files = (Array.isArray(feed.files) ? feed.files : []) as FeedFile[];
      for (const name of linuxArtifacts) {
        const entry = files.find((f) => f.url === name);
        if (!entry) { problems.push(`${name} is not in latest-linux.yml.`); continue; }
        const data = read(name);
        if (entry.size !== data.length) problems.push(`${name}: feed size ${String(entry.size)} is not the file size ${data.length}.`);
        if (entry.sha512 !== createHash("sha512").update(data).digest("base64")) problems.push(`${name}: feed sha512 does not match the file.`);
        const sig = typeof entry.signature === "string" ? entry.signature.trim() : "";
        if (!sig) { problems.push(`${name}: latest-linux.yml has no signature. Sign it (sign-update.ts) and run prepare-feed.ts.`); continue; }
        if (!verifySignature(data, sig, key)) problems.push(`${name}: the signature does not verify against the app's public key.`);
        if (!names.includes(name + ".sig")) problems.push(`${name}.sig is missing.`);
        else if (read(name + ".sig").toString("utf8").trim() !== sig) problems.push(`${name}.sig is not the signature in latest-linux.yml.`);
      }
      const first = files[0];
      if (first && (feed.path !== first.url || feed.sha512 !== first.sha512)) problems.push("latest-linux.yml: top-level path/sha512 do not match the first file.");
    }
  }

  if (!names.includes("SHA256SUMS.txt")) problems.push("SHA256SUMS.txt is missing.");
  else {
    const listed = new Map<string, string>();
    for (const line of read("SHA256SUMS.txt").toString("utf8").split(/\r?\n/)) {
      const m = /^([0-9a-f]{64}) [ *]?(.+)$/i.exec(line.trim());
      if (m) listed.set(m[2]!.trim(), m[1]!.toLowerCase());
    }
    for (const [name, hash] of listed) {
      if (!existsSync(join(dir, name))) { problems.push(`SHA256SUMS.txt lists ${name}, but the file is not in the folder.`); continue; }
      if (createHash("sha256").update(read(name)).digest("hex") !== hash) problems.push(`SHA256SUMS.txt: wrong hash for ${name}.`);
    }
    for (const name of names) if (name !== "SHA256SUMS.txt" && !listed.has(name)) problems.push(`SHA256SUMS.txt does not list ${name}.`);
  }
  return problems;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: check-release.ts <release dir>"); process.exit(2); }
  const problems = checkRelease(dir);
  if (problems.length) { console.error(`NOT READY TO PUBLISH (${problems.length}):`); for (const p of problems) console.error(`- ${p}`); process.exit(1); }
  console.log(`OK: ${dir} is ready to publish (Linux feed signed, SHA256SUMS complete).`);
}
