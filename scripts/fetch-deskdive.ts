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
//
// v0.2.0-rigwell.1 is built from upstream acabc64 plus four pull requests that are still open upstream
// (37 scoped capture, 38 Dexter click completion, 40 configurable deadline, 42 GPU reporting). Without 38
// every act call on an AMD box runs into the fixed 60 s deadline, so the stock v0.2.0 release is unusable
// there. Move REPOSITORY back to lymvista/DeskDive when those land upstream. Only three targets are pinned:
// Windows x64, Linux x64 and macOS arm64.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const VERSION = "v0.2.0-rigwell.1";
const REPOSITORY = "scottconverse/DeskDive";
const STAGE = path.resolve(import.meta.dir, "../desktop/build/stage/deskdive");

interface Asset {
  target: string;
  file: string;
  archive: "zip" | "tar.gz";
  sha256: string;
  binary: string;
}

const ASSETS: Asset[] = [
  { target: "x86_64-pc-windows-msvc", file: "deskdive-x86_64-pc-windows-msvc.zip", archive: "zip", sha256: "40a5a9c7105d155d82885835de0a073b9844c8f293445c88a3b2d723e4f42f8d", binary: "deskdive.exe" },
  { target: "x86_64-unknown-linux-gnu", file: "deskdive-x86_64-unknown-linux-gnu.tar.gz", archive: "tar.gz", sha256: "6d42aa3832825798b3fd5740bed3285d395dca38cf6603c7ce91575ee5426234", binary: "deskdive" },
  { target: "aarch64-apple-darwin", file: "deskdive-aarch64-apple-darwin.tar.gz", archive: "tar.gz", sha256: "1967ddd1e755f0d5d0e32c0b8d2167caffb31c63c421e342899364f8de4a30e5", binary: "deskdive" },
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
  // Git Bash on the Windows runner ships GNU tar, which reads "C:/..." as a remote host. Expand-Archive is portable there.
  if (archive === "zip" && process.platform === "win32") {
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Expand-Archive -LiteralPath $env:RIGWELL_ZIP -DestinationPath $env:RIGWELL_UNZIP -Force"], {
      encoding: "utf8", windowsHide: true, env: { ...process.env, RIGWELL_ZIP: file, RIGWELL_UNZIP: into },
    });
    if (result.status !== 0) throw new Error(`Expand-Archive failed for ${path.basename(file)}: ${(result.stderr || result.stdout || "").trim()}`);
    return;
  }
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
  // The package scripts set RIGWELL_TARGET_PLATFORM, so a cross-build stages the core for the target, not the host.
  const platform = (process.env.RIGWELL_TARGET_PLATFORM as NodeJS.Platform | undefined) ?? process.platform;
  const asset = target ? ASSETS.find((a) => a.target === target) : assetFor(platform, process.arch);
  if (!asset) throw new Error(`No pinned DeskDive build for ${target ?? `${platform}/${process.arch}`}; pinned: ${ASSETS.map((a) => a.target).join(", ")}`);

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
