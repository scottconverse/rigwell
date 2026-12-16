// Whistle's pure pieces (JSON, WAV splitting, pins) and the settings default. The real-engine test at the bottom only
// runs on this PC when explicitly asked (it downloads the pinned files), so CI skips it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeWav, resample } from "../../desktop/renderer/lib/wav.ts";
import { loadDesktopSettings, saveDesktopSettings, settingsPath } from "../../desktop/main/settings.ts";
import {
  assetPresent, ensureWhistleAssets, MAX_PIECE_SECONDS, parseWhistleOutput, platformKey,
  splitWav, transcribeWhistle, verifyAsset, WHISTLE_MODEL, type PinnedAsset,
} from "../../desktop/main/whistle.ts";

const dirs: string[] = [];
function tempHome(): string {
  const d = mkdtempSync(join(tmpdir(), "rigwell-whistle-test-"));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function wavSeconds(seconds: number, rate = 16000): Uint8Array {
  return encodeWav(new Float32Array(Math.round(seconds * rate)), rate);
}

function wavData(view: Uint8Array): { rate: number; channels: number; bits: number; data: number } {
  const v = new DataView(view.buffer, view.byteOffset, view.byteLength);
  return { channels: v.getUint16(22, true), rate: v.getUint32(24, true), bits: v.getUint16(34, true), data: v.getUint32(40, true) };
}

describe("needle output", () => {
  test("the text field is the transcript", () => {
    expect(parseWhistleOutput('{"text":" please refactor the login page ","words":[]}')).toBe(" please refactor the login page ");
    expect(parseWhistleOutput('{"text":"","words":[]}')).toBe("");
  });
  test("empty output says no transcript was produced", () => {
    expect(() => parseWhistleOutput("  \n")).toThrow(/no transcript/i);
  });
  test("garbage and objects without text are a clear error", () => {
    expect(() => parseWhistleOutput("not json")).toThrow(/could not be read/i);
    expect(() => parseWhistleOutput('{"words":[]}')).toThrow(/could not be read/i);
    expect(() => parseWhistleOutput("[1,2]")).toThrow(/could not be read/i);
  });
});

describe("WAV splitting", () => {
  test("70 s becomes 3 pieces, each at most 28 s, with correct headers", () => {
    const pieces = splitWav(wavSeconds(70), MAX_PIECE_SECONDS);
    expect(pieces).toHaveLength(3);
    const frames = pieces.map((p) => {
      const h = wavData(p);
      expect(h.rate).toBe(16000);
      expect(h.channels).toBe(1);
      expect(h.bits).toBe(16);
      expect(p.length).toBe(44 + h.data);
      return h.data / 2;
    });
    expect(frames[0] / 16000).toBeLessThanOrEqual(28);
    expect(frames[0]).toBe(28 * 16000);
    expect(frames[1]).toBe(28 * 16000);
    expect(frames[2]).toBe(14 * 16000);
    expect(frames.reduce((a, b) => a + b, 0)).toBe(70 * 16000);
  });
  test("a short recording stays one piece and silence gives none", () => {
    expect(splitWav(wavSeconds(3))).toHaveLength(1);
    expect(splitWav(wavSeconds(0))).toHaveLength(0);
  });
});

describe("pins and platform", () => {
  test("a file with the wrong bytes fails verification", async () => {
    const home = tempHome();
    const p = join(home, "needle.exe");
    writeFileSync(p, Buffer.alloc(WHISTLE_MODEL.size));
    const asset: PinnedAsset = { ...WHISTLE_MODEL, filename: "needle.exe" };
    expect(await verifyAsset(p, asset)).toBe(false);
    expect(assetPresent(p, asset)).toBe(true); // right size, so a run would still re-verify the hash
  });
  test("a download that does not match its checksum is refused before anything runs", async () => {
    const home = tempHome();
    const wrong = async () => new Response(new Uint8Array(16)); // right length is checked after the body
    await expect(ensureWhistleAssets(home, {
      platform: "win32", arch: "x64", env: { LOCALAPPDATA: join(home, "empty") }, fetchFn: wrong as unknown as typeof fetch,
    })).rejects.toThrow(/checksum|larger than expected/i);
  });
  test("Intel Macs get the explicit message; Apple Silicon is supported", () => {
    expect(() => platformKey("darwin", "x64")).toThrow("Whistle is not available for Intel Macs. Use a local command or a remote endpoint.");
    expect(platformKey("darwin", "arm64")).toBe("macos-arm64");
    expect(platformKey("win32", "x64")).toBe("windows-x86_64");
    expect(platformKey("linux", "arm64")).toBe("linux-arm64");
  });
});

describe("settings default", () => {
  test("a new settings file starts with Whistle", () => {
    expect(loadDesktopSettings(tempHome()).dictation.backend).toBe("whistle");
  });
  test("an old file that never configured a backend is upgraded to Whistle", () => {
    const home = tempHome();
    writeFileSync(settingsPath(home), JSON.stringify({ dictation: { backend: "off" } }));
    const settings = loadDesktopSettings(home);
    expect(settings.dictation.backend).toBe("whistle");
    expect(settings.settingsRevision).toBe(1);
    // The migration is remembered, so a later explicit Off survives the next launch.
    saveDesktopSettings(home, { ...settings, dictation: { ...settings.dictation, backend: "off" } });
    expect(loadDesktopSettings(home).dictation.backend).toBe("off");
  });
  test("an old empty command backend is upgraded, and a configured remote backend is kept", () => {
    const empty = tempHome();
    writeFileSync(settingsPath(empty), JSON.stringify({ dictation: { backend: "command", command: "" } }));
    expect(loadDesktopSettings(empty).dictation.backend).toBe("whistle");
    const remote = tempHome();
    writeFileSync(settingsPath(remote), JSON.stringify({ dictation: { backend: "remote", remoteEndpoint: "https://example.test/v1" } }));
    expect(loadDesktopSettings(remote).dictation.backend).toBe("remote");
  });
  test("a file from before dictation existed gets Whistle", () => {
    const home = tempHome();
    writeFileSync(settingsPath(home), JSON.stringify({ locale: "en" }));
    expect(loadDesktopSettings(home).dictation.backend).toBe("whistle");
  });
  test("an upgrade that already has the daemon settings but no desktop file gets Whistle", () => {
    const home = tempHome();
    writeFileSync(join(home, "settings.json"), JSON.stringify({ customModels: [] }));
    expect(loadDesktopSettings(home).dictation.backend).toBe("whistle");
  });
});

// Real run on this PC: PowerShell makes a spoken WAV, it is converted to 16 kHz mono, and the pinned Whistle files
// are downloaded and run. Skipped unless RIGWELL_WHISTLE_E2E=1, because it needs the network and the download.
const real = process.platform === "win32" && process.env.RIGWELL_WHISTLE_E2E === "1" ? test : test.skip;
real("a real needle run turns spoken audio into text", async () => {
  const home = tempHome();
  const raw = join(home, "say.wav");
  const ps = [
    "Add-Type -AssemblyName System.Speech;",
    "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;",
    `$s.SetOutputToWaveFile('${raw.replace(/'/g, "''")}');`,
    "$s.Speak('Please refactor the login page');$s.Dispose();",
  ].join(" ");
  const { execFileSync } = await import("node:child_process");
  execFileSync("powershell", ["-NoProfile", "-Command", ps], { timeout: 60_000 });

  // Decode the 16-bit PCM the synthesizer writes, then reuse Rigwell's own converter to 16 kHz mono.
  const bytes = readFileSync(raw);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = v.getUint32(24, true), channels = v.getUint16(22, true), bits = v.getUint16(34, true);
  expect(bits).toBe(16);
  const dataOffset = 44, frames = (bytes.length - dataOffset) / (2 * channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += v.getInt16(dataOffset + (i * channels + c) * 2, true) / 0x8000;
    mono[i] = sum / channels;
  }
  const wav = encodeWav(resample(mono, rate, 16000), 16000);
  const text = await transcribeWhistle(wav, { language: "en" }, { home });
  rmSync(raw, { force: true });
  console.log("WHISTLE TRANSCRIPT:", text);
  expect(text.toLowerCase()).toContain("login");
}, 180_000);
