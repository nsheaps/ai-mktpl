import { FRAME_MS } from "./frames.ts";

const PART = 320; // 20 ms
const REMEMBER = 250; // 5 seconds of parts

/** `faint`: not silent, but no louder than the noise around it. Only the recogniser can tell. */
export type Kind = "silence" | "faint" | "sound";

/**
 * Says whether a frame has sound that could be speech, against the background of the last seconds.
 * It decides only when recognition starts and when a pause is long enough. Whether there were
 * words is decided by the recogniser.
 */
export class Level {
  private recent: number[] = [];
  private noise = 0;

  /** `least`: loudness from 0 to 1 below which everything is silence. */
  constructor(private readonly least = 0.003) {}

  kind(pcm: Int16Array): Kind {
    const parts: number[] = [];
    for (let at = 0; at < pcm.length; at += PART) parts.push(loudness(pcm.subarray(at, at + PART)));
    const limit = Math.max(this.least, this.background() * 2.5, this.noise * 1.8);
    this.recent.push(...parts);
    if (this.recent.length > REMEMBER) this.recent.splice(0, this.recent.length - REMEMBER);
    const over = (least: number) =>
      parts.filter((part) => part > least).length >= Math.min(2, parts.length);
    return over(limit) ? "sound" : over(this.least) ? "faint" : "silence";
  }

  /** Sound that turned out to have no words: a steady noise of this kind is background from now on. */
  wasNoise(pcm: Int16Array) {
    const parts: number[] = [];
    for (let at = 0; at < pcm.length; at += PART) parts.push(loudness(pcm.subarray(at, at + PART)));
    this.noise = quantile(parts, 0.3);
  }

  /** Called for each quiet frame, so that a noise that has ended is forgotten in some seconds. */
  quiet() {
    this.noise *= 1 - FRAME_MS / 3000;
  }

  private background(): number {
    // Before there is a second of sound, the first word would count as its own background.
    return this.recent.length < 50 ? 0 : quantile(this.recent, 0.1);
  }
}

export function loudness(pcm: Int16Array): number {
  let sum = 0;
  for (const value of pcm) sum += value * value;
  return Math.sqrt(sum / Math.max(1, pcm.length)) / 32768;
}

function quantile(values: number[], part: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(part * (sorted.length - 1))]!;
}
