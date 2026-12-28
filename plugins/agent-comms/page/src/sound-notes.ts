// Tells the hub what the page sees of its sound, for the hub's log (`page.note`). It is there to find
// out why a voice gets quiet while a phone sleeps. Fixed words and numbers only: no names, no text.

import type { Call } from "./call.ts";
import { kindOf } from "./devices.ts";

export type Why =
  | "join"
  | "begin"
  | "end"
  | "hidden"
  | "shown"
  | "freeze"
  | "resume"
  | "sound"
  | "devices"
  | "volume"
  | "tick";
type Since = { at: number; clock: number };

/** What could not be sent at once is kept, but no more than this. */
const MOST = 20;
/** In a minute. The hub drops what is above 30 of all. */
const MOST_REPLIES = 10;

/** Silence is -100: minus infinity would be nothing in JSON. */
export const decibels = (loudness: number) =>
  Math.max(-100, Math.min(0, Math.round(20 * Math.log10(loudness))));

export class SoundNotes {
  private kept: { at: number; fields: object }[] = [];
  private joins = 0;
  private replies: number[] = [];

  constructor(private call: Call) {}

  /** The start and the end of replies must not take the place of what is said about hiding. */
  reply(why: "begin" | "end", since?: Since): void {
    const now = Date.now();
    this.replies = this.replies.filter((at) => now - at < 60_000);
    if (this.replies.length >= MOST_REPLIES) return;
    this.replies.push(now);
    this.add(why, since);
  }

  add(why: Why, since?: Since): void {
    this.kept = [...this.kept, { at: Date.now(), fields: this.fields(why, since) }].slice(-MOST);
    this.flush();
  }

  /** After each join, and whenever something has changed. */
  look(): void {
    const { joins } = this.call.numbers;
    if (joins === this.joins) return;
    this.joins = joins;
    this.add("join");
  }

  private flush(): void {
    while (this.kept.length > 0) {
      const { at, fields } = this.kept[0]!;
      const ago = Date.now() - at;
      if (!this.call.note({ ...fields, ...(ago > 100 ? { ago } : {}) })) return;
      this.kept.shift();
    }
  }

  private fields(why: Why, since?: Since): object {
    const { sound } = this.call;
    const { state, clock, delay, rate, volume, loudness, playing, faint, file, track } = sound.now;
    const { audioSession } = navigator as { audioSession?: { type?: string } };
    return {
      why,
      hidden: document.hidden,
      playing,
      ...(since && {
        since: Date.now() - since.at,
        ran: Math.max(0, Math.round((clock - since.clock) * 1000)),
      }),
      mic: track?.readyState ?? "none",
      ...(track && { micMuted: track.muted, micOn: track.enabled }),
      sound: state,
      delay: Math.round(delay * 1000),
      ...(why === "join" && rate ? { rate } : {}),
      volume,
      ...(playing && loudness !== undefined ? { level: decibels(loudness) } : {}),
      faint,
      // A hub that doesn't know a field refuses the whole line.
      ...(this.call.knows("page.note.try") ? { try: sound.trying, keeper: file } : {}),
      inputs: sound.microphones.length,
      outputs: sound.speakers.length,
      ...(track && { input: kindOf(sound.microphoneName) }),
      output: sound.speakerName ? kindOf(sound.speakerName) : "default",
      session: audioSession?.type ?? "none",
    };
  }
}
