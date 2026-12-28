// What the user said while the connection was lost, kept after the end of the call until the same
// person joins it again. Only in memory, and never for another call or name.

import { randomId } from "./frames.ts";
import { Outbox } from "./outbox.ts";

/** The user should not find a sentence from days ago in a call. */
const KEPT_MS = 24 * 60 * 60 * 1000;

/** The sound of one stream. Its numbers have no gaps, so another call needs another stream. */
export class Voice {
  readonly stream = randomId("st");
  readonly outbox = new Outbox();
  /** The last sound before each end of the call. An utterance ends there, whatever comes later. */
  readonly ends = new Set<number>();
}

type Left = { voice: Voice; call: string; code: string; name: string };

export class UnsentSound {
  private left: Left[] = [];
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private changed: () => void) {}

  keep(left: Left): void {
    left.voice.ends.add(left.voice.outbox.last);
    this.left.push(left);
    this.look();
  }

  /** Which call a code leads to is only known after joining, so this is a guess. */
  byCode(code: string, name: string): Voice | undefined {
    return this.fresh().find((one) => one.code === code && isSame(one.name, name))?.voice;
  }

  byCall(call: string, name: string): Voice | undefined {
    return this.fresh().find((one) => one.call === call && isSame(one.name, name))?.voice;
  }

  has(voice: Voice): boolean {
    return this.left.some((one) => one.voice === voice);
  }

  /** From here on it is sent like all sound of the call. */
  take(voice: Voice): void {
    if (!this.has(voice)) return;
    this.left = this.left.filter((one) => one.voice !== voice);
    this.look();
  }

  delete(): void {
    this.left = [];
    this.look();
  }

  get any(): boolean {
    return this.fresh().length > 0;
  }

  /** A phone may have slept through the timer. */
  private fresh(): Left[] {
    this.left = this.left.filter((one) => endOf(one) > Date.now());
    return this.left;
  }

  private look(): void {
    clearTimeout(this.timer);
    const ends = this.fresh().map(endOf);
    if (ends.length > 0) {
      this.timer = setTimeout(() => this.look(), Math.min(...ends) - Date.now());
    }
    this.changed();
  }
}

/** The hub gives all sound of a stream the name from the join, so it must not be another person's. */
const isSame = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();
const endOf = ({ voice }: Left) => (voice.outbox.waiting()[0]?.at ?? -Infinity) + KEPT_MS;
