// What a page sees of its own sound, for the hub's log. Only these fields and values, so that no word and no
// name of a device can get into the log.
import { type Frame, Refusal } from "./frames";
import type { LogFields } from "./log";

const MOST_A_MINUTE = 30;
const MINUTE = 60_000;

type Kind = "boolean" | readonly string[] | { least: number; most: number; whole: boolean };

const upTo = (most: number): Kind => ({ least: 0, most, whole: true });
/** A page can sleep for days, and then its first line must not be refused for it. */
const LONG = 30 * 24 * 60 * MINUTE;

const FIELDS: Record<string, Kind> = {
  /** What made the page send it. */
  why: [
    "join",
    "hidden",
    "shown",
    "freeze",
    "resume",
    "mic",
    "sound",
    "devices",
    "volume",
    "tick",
    "begin",
    "end",
  ],
  /** So many milliseconds ago, if it couldn't be sent at once. */
  ago: upTo(LONG),
  /** Milliseconds since hiding: by the clock on the wall, and by the clock of the sound. */
  since: upTo(LONG),
  ran: upTo(LONG),
  hidden: "boolean",
  /** The microphone's track: `readyState`, `muted` (by the system) and `enabled` (by the page). */
  mic: ["live", "ended", "none"],
  micMuted: "boolean",
  micOn: "boolean",
  /** The state of the page's `AudioContext`, its delay in milliseconds and its samples per second. */
  sound: ["running", "suspended", "interrupted", "closed", "none"],
  delay: upTo(MINUTE),
  rate: upTo(1_000_000),
  /** What the page itself has set, 1 is full. */
  volume: { least: 0, most: 10, whole: false },
  /** The loudness of the reply as the page gives it to the browser, in dBFS over the last second. */
  level: { least: -100, most: 0, whole: true },
  /** Whether the faint sound that keeps the page from being frozen is on. */
  faint: "boolean",
  /** Which try against the quiet voice is on, and whether its media file is running. */
  try: ["none", "media", "media-release", "raw"],
  keeper: "boolean",
  playing: "boolean",
  inputs: upTo(1000),
  outputs: upTo(1000),
  /** The kinds that the page concludes from the names. The output is the one it has chosen, which can differ. */
  input: ["default", "speaker", "earpiece", "wired", "bluetooth", "usb", "other", "unknown"],
  output: ["default", "speaker", "earpiece", "wired", "bluetooth", "usb", "other", "unknown"],
  /** `navigator.audioSession.type`, which only Safari has as far as we know. */
  session: [
    "auto",
    "playback",
    "transient",
    "transient-solo",
    "ambient",
    "play-and-record",
    "none",
  ],
};
/** These are in every frame. */
const FRAME = new Set(["v", "type", "id", "page", "call", "group"]);

function fits(kind: Kind, value: unknown): value is string | number | boolean {
  if (kind === "boolean") return typeof value === "boolean";
  if (typeof value === "string") return Array.isArray(kind) && kind.includes(value);
  if (typeof value !== "number" || Array.isArray(kind)) return false;
  const { least, most, whole } = kind as { least: number; most: number; whole: boolean };
  return value >= least && value <= most && (!whole || Number.isInteger(value));
}

export class PageNotes {
  private times: number[] = [];
  private left = 0;

  /** The fields for the log. `undefined`: there were too many in the last minute. */
  take(frame: Frame, now: number): LogFields | undefined {
    const fields: LogFields = {};
    for (const [field, value] of Object.entries(frame)) {
      if (FRAME.has(field)) continue;
      const kind = Object.hasOwn(FIELDS, field) ? FIELDS[field] : undefined;
      // The answer doesn't repeat what was sent.
      if (kind === undefined) throw new Refusal("bad-frame", "`page.note` has an unknown field.");
      if (!fits(kind, value)) throw new Refusal("bad-frame", `\`${field}\` can't have this value.`);
      fields[field] = value;
    }
    this.times = this.times.filter((at) => now - at < MINUTE);
    if (this.times.length >= MOST_A_MINUTE) {
      this.left += 1;
      return undefined;
    }
    this.times.push(now);
    if (this.left > 0) fields.left = this.left;
    this.left = 0;
    return fields;
  }
}
