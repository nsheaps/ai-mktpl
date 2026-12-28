// What the ear is told without looking.
//
// - `comes`, `leaves`: the session in the call, or the user, who joins or hangs up.
// - `lost`, `waiting`, `back`: the user's own connection. `back` also comes after a reload, and then
//   `comes` for the session, so that the ear can tell the two apart.
// - `ended`: the user is out of the call without having hung up.
//
// They are made here from sine waves. They go to the loudspeaker beside the replies, so they never
// count as one, and the browser's echo removal gets them too.

import type { CallState } from "./frames.ts";

export type Tone = "comes" | "leaves" | "lost" | "waiting" | "back" | "ended";

type Shape = {
  /** Hertz and the second at which it begins. Each note rings on to the end of the tone. */
  notes: [number, number][];
  seconds: number;
  /** The loudest moment, of 1. */
  peak: number;
};
const LOW = 330;
const HIGH = 523.3;
const TONES: Record<Tone, Shape> = {
  comes: {
    notes: [
      [LOW, 0],
      [HIGH, 0.13],
    ],
    seconds: 0.5,
    peak: 0.3,
  },
  leaves: {
    notes: [
      [HIGH, 0],
      [LOW, 0.13],
    ],
    seconds: 0.5,
    peak: 0.3,
  },
  lost: { notes: [[LOW, 0]], seconds: 0.35, peak: 0.18 },
  waiting: { notes: [[LOW, 0]], seconds: 0.12, peak: 0.07 },
  // The high note, where `lost` was the low one.
  back: { notes: [[HIGH, 0]], seconds: 0.3, peak: 0.3 },
  // Three, all low, so from its first moment it isn't `leaves`.
  ended: {
    notes: [
      [LOW, 0],
      [261.6, 0.18],
      [220, 0.36],
    ],
    seconds: 0.9,
    peak: 0.3,
  },
};
/** The waves of a note: times its pitch, level, and how fast it fades per second. */
const WAVES = [
  [1, 1, 7],
  [2, 0.2, 12],
] as const;
const RISE_S = 0.008;
const FALL_S = 0.02;
export const msOf = (tone: Tone) => TONES[tone].seconds * 1000;

/** The tone as sound, `rate` samples a second. */
export function samplesOf(tone: Tone, rate: number): Float32Array<ArrayBuffer> {
  const { notes, seconds, peak } = TONES[tone];
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const [pitch, begin] of notes) {
    for (let i = Math.round(begin * rate); i < samples.length; i++) {
      const t = i / rate - begin;
      let sum = 0;
      for (const [times, level, fade] of WAVES)
        sum += level * Math.exp(-fade * t) * Math.sin(2 * Math.PI * pitch * times * t);
      samples[i]! += sum * Math.min(1, t / RISE_S);
    }
  }
  const fall = Math.round(FALL_S * rate);
  for (let i = 1; i <= fall; i++) samples[samples.length - i]! *= (i - 1) / fall;
  const loudest = samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  return samples.map((one) => (one * peak) / loudest);
}

/** That something is over is only said if its beginning was heard. */
export const BEGINNINGS: Partial<Record<Tone, Tone[]>> = {
  comes: ["leaves"],
  leaves: ["comes"],
  back: ["lost", "waiting"],
};

export function play(context: AudioContext, tone: Tone): void {
  playSamples(context, samplesOf(tone, context.sampleRate));
}

export function playSamples(context: AudioContext, samples: Float32Array<ArrayBuffer>): void {
  // Without a press the browser keeps it, and it would be heard much later.
  if (context.state !== "running") return;
  const buffer = new AudioBuffer({ length: samples.length, sampleRate: context.sampleRate });
  buffer.copyToChannel(samples, 0);
  const source = new AudioBufferSourceNode(context, { buffer });
  source.connect(context.destination);
  source.start();
}

export type Times = {
  /** A break that is shorter makes no sound. */
  short: number;
  /** After a break the session may need so long to come back as well. The page asks again every 5
   *  seconds when a new hub doesn't know the call yet, so one more try fits in. */
  session: number;
  /** From one quiet tone to the next, at first and after `rareAfter`. */
  often: number;
  rare: number;
  rareAfter: number;
  /** Then a forgotten phone is silent. */
  silentAfter: number;
};
const TIMES: Times = {
  short: 2_000,
  session: 8_000,
  often: 4_000,
  rare: 15_000,
  rareAfter: 60_000,
  silentAfter: 600_000,
};

/** Decides which tone comes when. If connection and session go together, only the connection sounds,
 *  and `back` comes when both are there again. A reload of the page is no such break: the user is
 *  told that they are back, and then that the session is there. */
export class Tones {
  /** Whether a session is there, as the user knows it. */
  private here = false;
  /** The page was reloaded, and the user hasn't heard yet that they are back. */
  private returning = false;
  /** The user has been in the call since `begin`. Before that nothing can be lost. */
  private wasIn = false;
  /** The user is joining, and hasn't heard yet that it worked. */
  private joining = false;
  /** There is a break: the time it began. */
  private since = 0;
  /** `lost` was heard. */
  private heardLost = false;
  private soon?: ReturnType<typeof setTimeout>;
  private gone?: ReturnType<typeof setTimeout>;

  constructor(
    private ring: (tone: Tone) => void,
    private times: Times = TIMES,
  ) {}

  /** After a reload the user has heard that the page leaves. If it isn't back soon, the connection is
   *  lost for them, too. */
  begin(back: boolean): void {
    this.end();
    this.here = false;
    this.returning = back;
    this.wasIn = false;
    this.joining = !back;
    if (!back) return;
    this.since = Date.now();
    this.soon = setTimeout(() => this.lost(), this.times.session);
  }

  end(): void {
    clearTimeout(this.gone);
    this.gone = undefined;
    this.endBreak();
  }

  /** The connection or the hub is gone. */
  broken(): void {
    if (!this.wasIn) return;
    clearTimeout(this.gone);
    this.gone = undefined;
    if (this.since) return;
    this.since = Date.now();
    this.soon = setTimeout(() => this.lost(), this.times.short);
  }

  /** The hub has answered. `isIn`: it has let the page in, and didn't only say that it doesn't know
   *  the call yet. */
  session(state: CallState["session"], isIn = true): void {
    if (this.returning) {
      if (!isIn) return;
      this.returning = false;
      this.endBreak();
      this.ring("back");
    }
    this.wasIn = true;
    if (this.joining) {
      // One tone for the user and the session that is there already.
      this.joining = false;
      this.here = state === "here";
      return this.ring("comes");
    }
    if (state === "here") return this.isHere();
    if (!this.here) {
      this.endBreak(true); // Nobody else was there before either.
      return;
    }
    if (state === "nobody" && !this.since) return this.leaves();
    this.gone ??= setTimeout(
      () => this.leaves(),
      this.since ? this.times.session : this.times.short,
    );
  }

  private isHere(): void {
    clearTimeout(this.gone);
    this.gone = undefined;
    const before = this.here;
    this.here = true;
    if (!this.endBreak(true) && !before) this.ring("comes");
  }

  private leaves(): void {
    this.end();
    this.here = false;
    this.ring("leaves");
  }

  private lost(): void {
    this.heardLost = true;
    this.ring("lost");
    this.wait();
  }

  private wait(): void {
    const { often, rare, rareAfter, silentAfter } = this.times;
    this.soon = setTimeout(
      () => {
        if (Date.now() - this.since > silentAfter) return;
        this.ring("waiting");
        this.wait();
      },
      Date.now() - this.since < rareAfter ? often : rare,
    );
  }

  /** Whether `back` was played. */
  private endBreak(back = false): boolean {
    clearTimeout(this.soon);
    const { heardLost } = this;
    this.since = 0;
    this.heardLost = false;
    if (back && heardLost) this.ring("back");
    return back && heardLost;
  }
}
