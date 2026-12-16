// Stage the DeskDive core that a Rigwell release ships in resources/deskdive.
// The 16 MB binary is not committed: this script downloads one pinned release asset, checks the published
// SHA-256, and unpacks the executable into desktop/build/stage/deskdive, where electron-builder copies it.
// The catalog entry in src/mcp/connectors.json resolves {{rigwell.deskdive}} to that staged binary.
//
//   bun run deskdive:fetch              stage for this machine
//   bun run deskdive:fetch -- --target x86_64-unknown-linux-gnu
//   bun run deskdive:fetch -- --check   download and verify only, stage nothing
//   bun run deskdive:fetch -- --sign    sign the staged Windows binary (needs RIGWELL_SIGN=civiccast)
//
// Pinning: bump VERSION and every digest together, from the release's SHA256SUMS.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "v0.2.0";
const REPOSITORY = "lymvista/DeskDive";
const STAGE = path.resolve(import.meta.dir, "../desktop/build/stage/deskdive");

interface Asset {
  target: string;
  file: string;
  archive: "zip" | "tar.gz";
  sha256: string;
  binary: string;
}

const ASSETS: Asset[] = [
  { target: "x86_64-pc-windows-msvc", file: "deskdive-x86_64-pc-windows-msvc.zip", archive: "zip", sha256: "07839b1f4daf89af3c54433199cb75aa98614dab1bc627297d283ec09cffc4dc", binary: "deskdive.exe" },
  { target: "x86_64-unknown-linux-gnu", file: "deskdive-x86_64-unknown-linux-gnu.tar.gz", archive: "tar.gz", sha256: "d77d7b266f1df1806b992d9117a46d8fe3264861ad11ae7c17d39a49abf9e8d7", binary: "deskdive" },
  { target: "aarch64-unknown-linux-gnu", file: "deskdive-aarch64-unknown-linux-gnu.tar.gz", archive: "tar.gz", sha256: "3245ad8b6583a930811116f63da3852c9cdec711f7fb67c860182db898baf3db", binary: "deskdive" },
  { target: "x86_64-apple-darwin", file: "deskdive-x86_64-apple-darwin.tar.gz", archive: "tar.gz", sha256: "8bcbb7e44f5129c4c5af90068972d70e34acc48fa96226032d9e606c34e341d1", binary: "deskdive" },
  { target: "aarch64-apple-darwin", file: "deskdive-aarch64-apple-darwin.tar.gz", archive: "tar.gz", sha256: "802743addebe9cde0065f05ea455c17839fce33777377797c88b1e26f228e141", binary: "deskdive" },
];

export function assetFor(platform: NodeJS.Platform, arch: string): Asset | undefined {
  const target = platform === "win32" ? arch === "x64" ? "x86_64-pc-windows-msvc" : undefined
    : platform === "darwin" ? (arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin")
    : platform === "linux" ? (arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu")
    : undefined;
  return target ? ASSETS.find((a) => a.target === target) : undefined;
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function unpack(file: string, archive: Asset["archive"], into: string): void {
  // bsdtar reads zip on Windows and macOS; GNU tar does not, so Linux uses unzip.
  const program = archive === "tar.gz" ? "tar" : process.platform === "linux" ? "unzip" : "tar";
  const args = archive === "tar.gz" ? ["-xzf", file, "-C", into] : process.platform === "linux" ? ["-o", "-q", file, "-d", into] : ["-xf", file, "-C", into];
  const result = spawnSync(program, args, { encoding: "utf8" });
  if (result.error) throw new Error(`${program} is required to unpack ${path.basename(file)}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${program} failed: ${(result.stderr || result.stdout || "").trim()}`);
}

function findBinary(dir: string, name: string): string | undefined {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) {
      const nested = findBinary(file, name);
      if (nested) return nested;
    } else if (entry === name) return file;
  }
  return undefined;
}

async function main(argv: string[]): Promise<void> {
  const flag = (name: string) => argv.includes(name);
  const value = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const target = value("--target");
  const asset = target ? ASSETS.find((a) => a.target === target) : assetFor(process.platform, process.arch);
  if (!asset) throw new Error(`No pinned DeskDive build for ${target ?? `${process.platform}/${process.arch}`}; pinned: ${ASSETS.map((a) => a.target).join(", ")}`);

  const url = `https://github.com/${REPOSITORY}/releases/download/${VERSION}/${asset.file}`;
  console.log(`deskdive ${VERSION} ${asset.target}: ${asset.file}`);
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status} for ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = digest(bytes);
  if (actual !== asset.sha256) throw new Error(`SHA-256 mismatch for ${asset.file}: pinned ${asset.sha256}, downloaded ${actual}`);
  console.log(`sha256 ok ${actual} (${bytes.length} bytes)`);
  if (flag("--check")) return;

  const work = mkdtempSync(path.join(tmpdir(), "deskdive-fetch-"));
  try {
    const archive = path.join(work, asset.file);
    await Bun.write(archive, bytes);
    const extracted = path.join(work, "extracted");
    mkdirSync(extracted, { recursive: true });
    unpack(archive, asset.archive, extracted);
    const binary = findBinary(extracted, asset.binary);
    if (!binary) throw new Error(`${asset.binary} is not inside ${asset.file}`);
    mkdirSync(STAGE, { recursive: true });
    const staged = path.join(STAGE, asset.binary);
    if (existsSync(staged)) rmSync(staged);
    copyFileSync(binary, staged);
    if (process.platform !== "win32") chmodSync(staged, 0o755);
    console.log(`staged ${staged}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  if (flag("--sign")) {
    if (process.platform !== "win32") throw new Error("--sign applies to the Windows binary only");
    const staged = path.join(STAGE, asset.binary);
    const hook = path.resolve(import.meta.dir, "../desktop/packaging/sign-civiccast.cjs");
    const signed = spawnSync(process.execPath, [hook, staged], { stdio: "inherit" });
    if (signed.status !== 0) throw new Error("Signing failed; the binary is staged but unsigned");
    if (!existsSync(staged)) throw new Error("Signing removed the staged binary");
    console.log(`signed sha256 ${digest(readFileSync(staged))}`);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
