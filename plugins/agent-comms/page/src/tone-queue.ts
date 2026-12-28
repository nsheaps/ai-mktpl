// The tones one after the other, each only when it can be heard and is still true. What waits is
// decided here; which tone comes when is in tones.ts.

import { BEGINNINGS, msOf, type Tone } from "./tones.ts";

/** `unsaid`: before its turn came, it was over again, or a later one said more. `late`: the sound
 *  output wasn't there for too long. */
export type Fate = "played" | "waits" | "unsaid" | "late";

/** So long a tone waits for the sound output. After that it would only be a riddle. */
const KEEP_MS = 5_000;
const GAP_MS = 150;

type Hooks = {
  /** The output runs. Until then nothing is heard. */
  ready(): boolean;
  /** Something that a tone must not cover, such as a reply. It may last, and the tone stays true. */
  covers(tone: Tone): boolean;
  play(tone: Tone): void;
  tell(tone: Tone, fate: Fate): void;
};

export class ToneQueue {
  private waiting: { tone: Tone; since?: number }[] = [];
  private playing?: ReturnType<typeof setTimeout>;

  constructor(
    private hooks: Hooks,
    private times = { keep: KEEP_MS, gap: GAP_MS },
  ) {}

  add(tone: Tone): void {
    this.look(); // Those that are too old don't count any more.
    const last = this.waiting.at(-1)?.tone;
    if (last && BEGINNINGS[tone]?.includes(last)) {
      this.waiting.pop();
      this.hooks.tell(last, "unsaid");
      return this.hooks.tell(tone, "unsaid");
    }
    // Two things that are both true: the user is back in the call, and the session is there.
    // Otherwise only the latest still says how things are.
    if (!(last === "back" && tone === "comes")) this.clear();
    this.waiting.push({ tone });
    this.look();
    if (this.waiting.some((one) => one.tone === tone)) this.hooks.tell(tone, "waits");
  }

  /** Whenever something has changed. */
  look(): void {
    const ready = this.hooks.ready();
    for (const one of [...this.waiting]) {
      one.since ??= ready ? undefined : Date.now();
      if (one.since && Date.now() - one.since > this.times.keep) {
        this.waiting = this.waiting.filter((other) => other !== one);
        this.hooks.tell(one.tone, "late");
      } else if (ready) one.since = undefined;
    }
    const [next] = this.waiting;
    if (!next || !ready || this.playing || this.hooks.covers(next.tone)) return;
    this.waiting.shift();
    this.hooks.play(next.tone);
    this.hooks.tell(next.tone, "played");
    this.playing = setTimeout(
      () => {
        this.playing = undefined;
        this.look();
      },
      msOf(next.tone) + this.times.gap,
    );
  }

  /** Nothing of what waits is heard any more. */
  clear(): void {
    for (const { tone } of this.waiting.splice(0)) this.hooks.tell(tone, "unsaid");
  }
}
