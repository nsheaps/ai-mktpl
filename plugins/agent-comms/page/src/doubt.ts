// What speaks against a reply having been heard. "Played" only means that the browser took
// the sound. Whether it could be heard, no page knows: the phone can make it silent afterwards.

export type Doubt = "hidden" | "stopped" | "delay" | "devices";
export type Moment = {
  /** In milliseconds. */
  at: number;
  hidden: boolean;
  running: boolean;
  /** Seconds that the sound has run. */
  clock: number;
  /** Seconds of it that have come out, as the browser reckons. */
  out?: number;
  delay: number;
  devices: string;
};

const JUMP_S = 0.1;
/** The clocks are read one after the other, and a busy page reads them late. */
const BEHIND_S = 1;

/** Watches one reply, from its first sound to its last. */
export class Watch {
  private found = new Set<Doubt>();

  constructor(private first: Moment) {
    this.look(first);
  }

  /** The same reply once more, after a lost connection. What was found before stays. */
  goOn(now: Moment): void {
    this.first = now;
  }

  look(now: Moment): void {
    const { first, found } = this;
    if (now.hidden) found.add("hidden");
    const missing = (now.at - first.at) / 1000 - (now.clock - first.clock);
    const behind = now.out === undefined ? 0 : now.clock - now.out - now.delay;
    if (!now.running || missing > BEHIND_S || behind > BEHIND_S) found.add("stopped");
    if (Math.abs(now.delay - first.delay) > JUMP_S) found.add("delay");
    if (now.devices !== first.devices) found.add("devices");
  }

  get doubts(): Doubt[] {
    return [...this.found];
  }
}
