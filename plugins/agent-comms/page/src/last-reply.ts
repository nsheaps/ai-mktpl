// What the page tells the hub after a lost connection: the reply it was playing, and how far. The hub
// goes on from there. It also names one that ended just before, whose `played` may not have arrived:
// or the user would hear its end again.

import type { Doubt } from "./doubt.ts";

/** So long the hub keeps a reply. */
const KEPT_MS = 60_000;

type Heard = { entry: string; ms: number; end?: true; stopped?: true; doubt?: Doubt[] };

export class LastReply {
  private last?: Heard;
  private at = 0;
  private lost = false;

  /** What the player says. After the loss it only says that it was stopped. */
  report(last: { entry: string; ms: number; end: boolean; stopped: boolean; doubts: Doubt[] }) {
    if (this.lost) return;
    const { entry, ms, end, stopped, doubts } = last;
    this.last = { entry, ms };
    if (stopped) this.last.stopped = true;
    else if (end) this.last.end = true;
    if (this.last.end && doubts.length > 0) this.last.doubt = doubts;
    this.at = Date.now();
  }

  /** `playing`: the player may not have said anything about it yet. */
  lose(playing?: string): void {
    if (this.lost) return;
    this.lost = true;
    if (playing && this.last?.entry !== playing) this.last = { entry: playing, ms: 0 };
    if (playing) this.at = Date.now();
  }

  /** The user talks while the connection is gone, or presses the stop sign. */
  pushAside(): void {
    if (this.lost && this.last && !this.last.end) this.last.stopped = true;
  }

  /** The hub knows it now, or the call is over. */
  forget(): void {
    this.last = undefined;
    this.lost = false;
  }

  get heard(): Heard | null {
    return this.last && Date.now() - this.at < KEPT_MS ? this.last : null;
  }
}
