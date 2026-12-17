// Microphone capture for dictation. The recording stays in this window until the main process hands it to the speech-to-text
// backend the user configured (offline by default). Needs a real or fake audio device, so it is covered by the Electron test.
import { toSpeechWav } from "./wav.ts";

export interface Recording {
  /** Stops recording and returns 16 kHz mono WAV bytes. */
  stop(): Promise<Uint8Array>;
  /** Stops and discards. */
  cancel(): void;
  /** Current input level, 0 to 1. Missing when the browser cannot analyse the stream. */
  level?(): number;
}

/** What the microphone button does on its first click: record, install the built-in engine, or explain the setup. */
export function dictationFirstStep(status: { ready: boolean; canDownload?: boolean }): "record" | "download" | "explain" {
  // The built-in engine reports ready before its one-time download, so check for that first.
  if (status.canDownload) return "download";
  if (status.ready) return "record";
  return "explain";
}

export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This computer has no microphone API available.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => { throw new Error(`The microphone could not be opened: ${(e as Error).message}`); });
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.start();
  // The level meter is optional: if Web Audio is unavailable, recording still works.
  let audio: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let samples: Uint8Array<ArrayBuffer> | undefined;
  try {
    audio = new AudioContext();
    void audio.resume().catch(() => {});
    analyser = audio.createAnalyser();
    analyser.fftSize = 256;
    audio.createMediaStreamSource(stream).connect(analyser);
    samples = new Uint8Array(analyser.fftSize);
  } catch { audio = undefined; analyser = undefined; samples = undefined; }
  const release = () => { stream.getTracks().forEach((t) => t.stop()); if (audio) void audio.close().catch(() => {}); };
  return {
    level: analyser && samples ? () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) { const x = (v - 128) / 128; sum += x * x; }
      return Math.min(1, Math.sqrt(sum / samples.length) * 4);
    } : undefined,
    stop: () => new Promise<Uint8Array>((resolve, reject) => {
      rec.onstop = async () => {
        release();
        try {
          const ctx = new AudioContext();
          const buf = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
          const channels = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
          void ctx.close();
          resolve(toSpeechWav(channels, buf.sampleRate));
        } catch (e) { reject(new Error(`The recording could not be read: ${(e as Error).message}`)); }
      };
      if (rec.state === "inactive") rec.onstop(new Event("stop")); else rec.stop();
    }),
    cancel: () => { rec.onstop = null; try { if (rec.state !== "inactive") rec.stop(); } catch { /* already stopped */ } release(); },
  };
}
