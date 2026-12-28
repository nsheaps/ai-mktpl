// When the user hears that the session has taken their words, that it works, and that it needs them.
// None of them comes while the user talks, and "needs you" waits until a reply is over: in a call,
// the page doesn't talk over the user.

import type { Signal } from "./signal-sounds.ts";

/** How things are, as far as the signals need it. */
export type Now = {
  /** What the session does; undefined as long as that isn't known. */
  state?: string;
  replying: boolean;
  talking: boolean;
};
export type SignalTimes = { every: number; silentAfter: number };
/** After 2 minutes without a sign of life nobody knows whether it still works. */
const TIMES: SignalTimes = { every: 4_000, silentAfter: 120_000 };

export class Signals {
  /** The user's spoken words that the session hasn't got yet, by their numbers. */
  private open = new Set<number>();
  private takenTo = -1;
  /** The last one known, also while the connection is gone. */
  private state?: string;
  /** "Needs you" hasn't been heard yet. */
  private owed = false;
  private aliveAt = 0;
  private timer?: ReturnType<typeof setInterval>;
  private talking = false;

  constructor(
    private ring: (signal: Signal) => void,
    private times: SignalTimes = TIMES,
  ) {}

  /** After each change in the call. */
  look({ state, replying, talking }: Now): void {
    this.talking = talking;
    if (state) {
      const begins = state === "needs-user" && this.state !== undefined && this.state !== state;
      this.owed = state === "needs-user" && (this.owed || begins);
      this.state = state;
    }
    if (this.owed && state && !replying && !talking) {
      this.owed = false;
      this.ring("needs-user");
    }
    if (state !== "working" || replying || talking) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    this.timer ??= setInterval(() => {
      if (Date.now() - this.aliveAt < this.times.silentAfter) this.ring("working");
    }, this.times.every);
  }

  /** Something has come from the session. */
  alive(): void {
    this.aliveAt = Date.now();
  }

  said(seq: number): void {
    if (seq > this.takenTo) this.open.add(seq);
  }

  /** The user's words up to this one were handed to the session, also while it is busy. */
  taken(through: number): void {
    if (!(through > this.takenTo)) return;
    this.takenTo = through;
    this.alive();
    const words = [...this.open].filter((seq) => seq <= through);
    if (words.length === 0 || this.talking) return; // What they say now gets its own sound.
    for (const seq of words) this.open.delete(seq);
    this.ring("taken");
  }

  /** The call is over, or another one begins. */
  end(): void {
    this.look({ replying: false, talking: false });
    this.state = undefined;
    this.owed = false;
    this.open.clear();
    this.takenTo = -1;
  }
}

/** Of several sessions, the one that needs the user counts first. */
export function stateOf(people: { kind: string; state?: string }[]): string | undefined {
  const states = people.filter(({ kind }) => kind === "agent").map(({ state }) => state);
  return ["needs-user", "working"].find((one) => states.includes(one)) ?? states[0];
}
