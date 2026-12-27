// Tries against a voice that gets quiet or silent while a phone sleeps. They are
// under Debug, off at first, and gone after a reload. None of them is proven to help.
//
// By Chrome's source and Android's papers: a page with only an AudioContext counts for nothing on
// Android, and Android 17 silences it out of sight. A media file that runs along gives it a media
// service, but stops the music of other apps and perhaps navigation.

import { FAINT_RATE, faintSamples } from "./keep-awake.ts";

export const TRIES = ["none", "media", "media-release", "raw"] as const;
/** `media-release`: the microphone is really closed, too, while the user can't be heard. `raw`: the
 *  microphone without processing. */
export type Try = (typeof TRIES)[number];

export const runsAlong = (one: Try) => one === "media" || one === "media-release";

/** The same faint sound as in `keep-awake.ts`: a silent file might not keep the page from freezing. */
export class MediaFile {
  private element?: HTMLAudioElement;

  constructor(private changed: () => void) {}

  /** In a press, or the browser may refuse. A headset's button can stop it; the next press starts it. */
  run(): void {
    if (!this.element) {
      this.element = new Audio(URL.createObjectURL(wav(faintSamples(), FAINT_RATE)));
      this.element.loop = true;
      this.element.onplaying = this.element.onpause = this.changed;
    }
    if (this.element.paused) void this.element.play().catch(() => {});
  }

  stop(): void {
    const { element } = this;
    if (!element) return;
    this.element = undefined;
    element.onplaying = element.onpause = null;
    element.pause();
    URL.revokeObjectURL(element.src);
    element.removeAttribute("src");
    element.load(); // Lets go of the service at once.
  }

  get isRunning(): boolean {
    return this.element !== undefined && !this.element.paused;
  }
}

/** One channel, 16 bits. */
export function wav(samples: Float32Array, rate: number): Blob {
  const bytes = samples.length * 2;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const word = (at: number, text: string) =>
    [...text].forEach((one, i) => view.setUint8(at + i, one.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, bytes, true);
  samples.forEach((one, i) => view.setInt16(44 + i * 2, Math.round(one * 32_767), true));
  return new Blob([view.buffer], { type: "audio/wav" });
}
