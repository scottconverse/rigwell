// Whistle: a small offline speech-to-text program (`needle`) plus one model file (`whistle.cact`).
// The pins below are copied from the owner's other product (TextFlowKit, src/textflowkit/core/whistle_assets.py):
// only the exact pinned URLs are fetched, the bytes are checked against the pinned size and SHA-256, and a file that
// fails either check is never run. No Electron imports, so this module runs in the main process and under Bun in tests.
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync, chmodSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const WHISTLE_MODEL_REVISION = "b358ddadd89b7a713b5aa131f23032d3cca1b251";
export const NEEDLE_BINARY_REVISION = "2ae11323dc000f5e70c49f7403efa6af12ba9e67";
/** One directory per pin, so an updated pin never reuses bytes from an older one. */
export const ASSET_REVISION = NEEDLE_BINARY_REVISION;

export interface PinnedAsset {
  filename: string;
  url: string;
  sha256: string;
  size: number;
}

export const WHISTLE_MODEL: PinnedAsset = {
  filename: "whistle.cact",
  url: `https://huggingface.co/Cactus-Compute/whistle/resolve/${WHISTLE_MODEL_REVISION}/whistle.cact`,
  sha256: "b6e02f048568ac5d01a2042556c658061e699acbc0aa2a1439f52f3d461dffeb",
  size: 16919407,
};

export const PLATFORM_BINARIES: Record<string, PinnedAsset> = {
  "windows-x86_64": {
    filename: "needle.exe",
    url: `https://huggingface.co/Cactus-Compute/needle3/resolve/${NEEDLE_BINARY_REVISION}/windows-x86_64/needle.exe`,
    sha256: "e8863ca0c06a47d406777077f1ba728b58e57d77fedff252dbe6827d588acc8c",
    size: 1563136,
  },
  "windows-arm64": {
    filename: "needle.exe",
    url: `https://huggingface.co/Cactus-Compute/needle3/resolve/${NEEDLE_BINARY_REVISION}/windows-arm64/needle.exe`,
    sha256: "8a333b4829f4a6f230e26ab1998c17ad442a97c650934448db1c63eed91b0cea",
    size: 1352704,
  },
  "linux-x86_64": {
    filename: "needle",
    url: `https://huggingface.co/Cactus-Compute/needle3/resolve/${NEEDLE_BINARY_REVISION}/linux-x86_64/needle`,
    sha256: "f38dc4b0345d66b4e385734ad0f12af43ac6e2cfa1752d0795af5c137200c8e4",
    size: 1541680,
  },
  "linux-arm64": {
    filename: "needle",
    url: `https://huggingface.co/Cactus-Compute/needle3/resolve/${NEEDLE_BINARY_REVISION}/linux-arm64/needle`,
    sha256: "6fc25a97def475e1c7d1933a4a219d4e37076be77974e76dd331d9e0cd97f3cb",
    size: 1431816,
  },
  "macos-arm64": {
    filename: "needle",
    url: `https://huggingface.co/Cactus-Compute/needle3/resolve/${NEEDLE_BINARY_REVISION}/macos-arm64/needle`,
    sha256: "342fa2c6f140e702354a99c4201c9057535ec908eed35c7382e911a19d1d2724",
    size: 1089896,
  },
};

/** Whistle's advertised languages. A value outside this list is refused before anything is downloaded. */
export const WHISTLE_LANGUAGES = ["en", "de", "fr", "es", "it", "nl", "pl"] as const;

/** The native CLI refuses clips longer than 30 s; 28 s leaves room for rounding. */
export const MAX_PIECE_SECONDS = 28;

export const DOWNLOAD_HINT = "Whistle downloads about 18 MB once, the first time you dictate.";

export class WhistleError extends Error {
  constructor(message: string, readonly code: "not-configured" | "failed" | "empty" = "failed") { super(message); }
}

/** The published platform folder for this machine, or an explicit refusal. */
export function platformKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const a = arch === "x64" ? "x86_64" : arch === "arm64" ? "arm64" : arch;
  if (platform === "darwin" && a === "x86_64") {
    throw new WhistleError("Whistle is not available for Intel Macs. Use a local command or a remote endpoint.", "not-configured");
  }
  const folder = platform === "win32" ? `windows-${a}` : platform === "darwin" ? `macos-${a}` : platform === "linux" ? `linux-${a}` : "";
  if (!PLATFORM_BINARIES[folder]) {
    throw new WhistleError(`Whistle is not available on this computer (${folder || platform}). Use a local command or a remote endpoint.`, "not-configured");
  }
  return folder;
}

export function assetsDir(home: string): string {
  return join(home, "whistle", ASSET_REVISION);
}

export function assetPaths(home: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): { binary: PinnedAsset; needle: string; model: string; dir: string } {
  const binary = PLATFORM_BINARIES[platformKey(platform, arch)];
  const dir = assetsDir(home);
  return { binary, needle: join(dir, binary.filename), model: join(dir, WHISTLE_MODEL.filename), dir };
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    let data: Buffer;
    try { data = readFileSync(path); } catch (e) { reject(e); return; }
    hash.update(data);
    resolve(hash.digest("hex"));
  });
}

/** True only when the file exists with exactly the pinned size and SHA-256. */
export async function verifyAsset(path: string, asset: PinnedAsset): Promise<boolean> {
  try {
    if (statSync(path).size !== asset.size) return false;
    return (await sha256File(path)) === asset.sha256;
  } catch {
    return false;
  }
}

/** Cheap readiness check (presence and size); the hash is checked before every run and on download. */
export function assetPresent(path: string, asset: PinnedAsset): boolean {
  try { return statSync(path).isFile() && statSync(path).size === asset.size; } catch { return false; }
}

export interface WhistleDeps {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Places from which an already-downloaded, verified copy may be reused instead of downloaded again. */
function localCaches(env: Record<string, string | undefined>, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [];
  const local = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const roots = [env.TEXTFLOWKIT_MODELS_DIR, join(local, "TextFlowKit", "whistle"), join(local, "CivicCastBrief", "whistle")];
  return roots.filter((r): r is string => !!r);
}

async function copyFromCache(source: string, dest: string, asset: PinnedAsset): Promise<boolean> {
  if (!(await verifyAsset(source, asset))) return false;
  try { copyFileSync(source, dest); } catch { return false; }
  return verifyAsset(dest, asset);
}

async function downloadAsset(dest: string, asset: PinnedAsset, deps: WhistleDeps): Promise<void> {
  const fetchFn = deps.fetchFn ?? fetch;
  const timeout = deps.timeoutMs ?? 600_000;
  let res: Response;
  try {
    res = await fetchFn(asset.url, { signal: AbortSignal.timeout(timeout), redirect: "follow" });
  } catch (e) {
    throw new WhistleError(`Whistle could not be downloaded: ${(e as Error).message}`, "failed");
  }
  if (!res.ok || !res.body) throw new WhistleError(`Whistle could not be downloaded (HTTP ${res.status}).`, "failed");
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > asset.size) throw new WhistleError("The Whistle download was larger than expected, so it was refused.", "failed");

  const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
  const hash = createHash("sha256");
  let total = 0;
  const fd = openSync(tmp, "w");
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > asset.size) throw new WhistleError("The Whistle download was larger than expected, so it was refused.", "failed");
      hash.update(value);
      writeSync(fd, value);
    }
  } catch (e) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    if (e instanceof WhistleError) throw e;
    throw new WhistleError(`Whistle could not be downloaded: ${(e as Error).message}`, "failed");
  }
  closeSync(fd);
  if (total !== asset.size || hash.digest("hex") !== asset.sha256) {
    rmSync(tmp, { force: true });
    throw new WhistleError("The Whistle download did not match its checksum, so it was not used.", "failed");
  }
  rmSync(dest, { force: true }); // Windows rename does not reliably replace an existing file
  renameSync(tmp, dest);
}

/** Downloads (or reuses) and verifies both pinned files. Returns the paths to run. */
export async function ensureWhistleAssets(home: string, deps: WhistleDeps = {}): Promise<{ needle: string; model: string; dir: string }> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const { binary, needle, model, dir } = assetPaths(home, platform, deps.arch ?? process.arch);
  mkdirSync(dir, { recursive: true });

  const wants: Array<{ path: string; asset: PinnedAsset }> = [{ path: needle, asset: binary }, { path: model, asset: WHISTLE_MODEL }];
  for (const { path, asset } of wants) {
    if (assetPresent(path, asset) && (await verifyAsset(path, asset))) continue;
    let placed = false;
    for (const root of localCaches(env, platform)) {
      for (const source of [join(root, platformKey(platform, deps.arch ?? process.arch), asset.filename), join(root, asset.filename)]) {
        if (source === path) continue;
        if (await copyFromCache(source, path, asset)) { placed = true; break; }
      }
      if (placed) break;
    }
    if (!placed) await downloadAsset(path, asset, deps);
    if (!(await verifyAsset(path, asset))) throw new WhistleError("Whistle failed its checksum check, so it was not used.", "failed");
    if (platform !== "win32") { try { chmodSync(path, 0o755); } catch { /* best effort */ } }
  }
  return { needle, model, dir };
}

// --- WAV splitting ----------------------------------------------------------

interface WavInfo { sampleRate: number; channels: number; bitsPerSample: number; blockAlign: number; dataOffset: number; dataLength: number }

function parseWav(wav: Uint8Array): WavInfo {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (wav.length < 12 || String.fromCharCode(...wav.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...wav.subarray(8, 12)) !== "WAVE") {
    throw new WhistleError("The recording is not a WAV file.", "failed");
  }
  let off = 12, fmt: Omit<WavInfo, "dataOffset" | "dataLength"> | null = null, dataOffset = -1, dataLength = 0;
  while (off + 8 <= wav.length) {
    const id = String.fromCharCode(...wav.subarray(off, off + 4));
    const size = v.getUint32(off + 4, true);
    const payload = off + 8;
    if (id === "fmt " && payload + 16 <= wav.length) {
      fmt = { channels: v.getUint16(payload + 2, true), sampleRate: v.getUint32(payload + 4, true), blockAlign: v.getUint16(payload + 12, true), bitsPerSample: v.getUint16(payload + 14, true) };
    } else if (id === "data") {
      dataOffset = payload;
      dataLength = Math.min(size, Math.max(0, wav.length - payload));
      break;
    }
    off = payload + size + (size & 1);
  }
  if (!fmt || dataOffset < 0 || !fmt.sampleRate || !fmt.blockAlign) throw new WhistleError("The recording is not a readable WAV file.", "failed");
  return { ...fmt, dataOffset, dataLength };
}

function wavHeader(channels: number, sampleRate: number, bitsPerSample: number, dataBytes: number): Uint8Array {
  const h = new Uint8Array(44);
  const v = new DataView(h.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  const blockAlign = channels * (bitsPerSample / 8);
  str(0, "RIFF"); v.setUint32(4, 36 + dataBytes, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * blockAlign, true); v.setUint16(32, blockAlign, true); v.setUint16(34, bitsPerSample, true);
  str(36, "data"); v.setUint32(40, dataBytes, true);
  return h;
}

/** Consecutive pieces of at most `maxSeconds`, each a complete 16-bit PCM WAV with its own header. */
export function splitWav(wav: Uint8Array, maxSeconds = MAX_PIECE_SECONDS): Uint8Array[] {
  const info = parseWav(wav);
  const framesPerPiece = Math.max(1, Math.floor(maxSeconds * info.sampleRate));
  const totalFrames = Math.floor(info.dataLength / info.blockAlign);
  if (totalFrames === 0) return [];
  const out: Uint8Array[] = [];
  for (let start = 0; start < totalFrames; start += framesPerPiece) {
    const frames = Math.min(framesPerPiece, totalFrames - start);
    const bytes = frames * info.blockAlign;
    const src = wav.subarray(info.dataOffset + start * info.blockAlign, info.dataOffset + start * info.blockAlign + bytes);
    const piece = new Uint8Array(44 + bytes);
    piece.set(wavHeader(info.channels, info.sampleRate, info.bitsPerSample, bytes), 0);
    piece.set(src, 44);
    out.push(piece);
  }
  return out;
}

/** The `text` field of the one JSON object needle prints. Anything else is refused. */
export function parseWhistleOutput(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) throw new WhistleError("Whistle produced no transcript.", "empty");
  let obj: unknown;
  try { obj = JSON.parse(trimmed); } catch { throw new WhistleError("Whistle returned output that could not be read.", "failed"); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof (obj as { text?: unknown }).text !== "string") {
    throw new WhistleError("Whistle returned output that could not be read.", "failed");
  }
  return (obj as { text: string }).text;
}

// --- running ----------------------------------------------------------------

export interface WhistleSettings { language: string }

export interface WhistleRunDeps extends WhistleDeps { home?: string; pieceTimeoutMs?: number }

function runNeedle(file: string, args: string[], timeoutMs: number, env: Record<string, string | undefined>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: env as NodeJS.ProcessEnv, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return reject(new WhistleError("The Whistle program could not be started.", "not-configured"));
        return reject(new WhistleError(`Whistle could not transcribe the recording: ${String(stderr || err.message).trim().slice(-400)}`, "failed"));
      }
      resolve(stdout);
    });
  });
}

/** Turns 16 kHz mono WAV audio into text with Whistle, splitting long recordings into pieces of at most 28 s. */
export async function transcribeWhistle(wav: Uint8Array, settings: WhistleSettings, deps: WhistleRunDeps = {}): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const env = deps.env ?? process.env;
  platformKey(platform, arch); // an unsupported machine is refused before anything is downloaded
  const language = (settings.language ?? "").trim().toLowerCase();
  if (language && !(WHISTLE_LANGUAGES as readonly string[]).includes(language)) {
    throw new WhistleError(`Whistle does not support the language "${language}". Choose one of: ${WHISTLE_LANGUAGES.join(", ")}.`, "not-configured");
  }
  const home = deps.home ?? env.RIGWELL_HOME ?? join(homedir(), ".rigwell");
  const { binary, needle, model } = assetPaths(home, platform, arch);
  if (!(await verifyAsset(needle, binary)) || !(await verifyAsset(model, WHISTLE_MODEL))) {
    // Missing or damaged: fetch/copy and verify first, then hash once more before running.
    await ensureWhistleAssets(home, deps);
    if (!(await verifyAsset(needle, binary)) || !(await verifyAsset(model, WHISTLE_MODEL))) {
      throw new WhistleError("Whistle failed its checksum check, so it was not used.", "failed");
    }
  }
  const pieces = splitWav(wav, MAX_PIECE_SECONDS);
  if (!pieces.length) return "";
  const dir = mkdtempSync(join(tmpdir(), "rigwell-whistle-"));
  const texts: string[] = [];
  try {
    for (let i = 0; i < pieces.length; i++) {
      const clip = join(dir, `piece-${i}.wav`);
      writeFileSync(clip, pieces[i]);
      const args = ["--model", model, "--audio-word-timestamps"];
      if (language) args.push("--audio-language", language);
      args.push("--audio", clip);
      texts.push(parseWhistleOutput(await runNeedle(needle, args, deps.pieceTimeoutMs ?? 120_000, env)));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return texts.join(" ").trim();
}

/**
 * What the settings page shows without downloading or hashing. `ready` means the microphone may start: on a supported
 * platform Whistle is always able to run, downloading its files on first use if they are not present yet. `canDownload`
 * tells the settings page to offer "Download now".
 */
export function whistleStatus(home: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): { ready: boolean; canDownload: boolean; message: string } {
  try {
    const { binary, needle, model } = assetPaths(home, platform, arch);
    const installed = assetPresent(needle, binary) && assetPresent(model, WHISTLE_MODEL);
    return { ready: true, canDownload: !installed, message: installed ? "Ready. Whistle works offline." : DOWNLOAD_HINT };
  } catch (e) {
    return { ready: false, canDownload: false, message: (e as Error).message };
  }
}
