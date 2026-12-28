// Slows down sessions that answer each other without end. It doesn't recognise such an exchange,
// it only counts. The count is in memory, so after a restart of the hub it begins anew.

const HOUR_MS = 60 * 60 * 1000;
/** So many messages an hour may go between two sessions, both directions together. */
export const BETWEEN = 60;
/** So many messages an hour may go to one session, from all together. */
export const TO_ONE = 240;

/** A limit as the user has written it, or nothing if it isn't a whole number from 1 on. */
export function most(setting: string): number | undefined {
  const n = Number(setting);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

interface Taken {
  from: string;
  at: number;
}

export class Limits {
  /** By receiver, in the order in which the hub took them. */
  private taken = new Map<string, Taken[]>();

  constructor(
    private readonly now: () => number,
    private readonly between = BETWEEN,
    private readonly toOne = TO_ONE,
  ) {}

  add(from: string, to: string): void {
    this.taken.set(to, [...this.recent(to), { from, at: this.now() }]);
  }

  /** From when on another message works, or nothing if one may go now. */
  end(from: string, to: string): number | undefined {
    const there = this.lastHour(to);
    const back = from === to ? [] : this.lastHour(from).filter((m) => m.from === to);
    const ends = [
      endOf(there, this.toOne),
      endOf([...there.filter((m) => m.from === from), ...back], this.between),
    ].filter((end) => end !== undefined);
    return ends.length > 0 ? Math.max(...ends) : undefined;
  }

  /** Forgets receivers that have got nothing for an hour. */
  tidy(): void {
    for (const to of this.taken.keys()) if (this.recent(to).length === 0) this.taken.delete(to);
  }

  private recent(to: string): Taken[] {
    return (this.taken.get(to) ?? []).filter(({ at }) => at > this.now() - HOUR_MS);
  }

  /** Without those from the future: if the Mac's clock is set back, they would block for as long. */
  private lastHour(to: string): Taken[] {
    return this.recent(to).filter(({ at }) => at <= this.now());
  }
}

/** When so many of these are over an hour old that another one fits. */
function endOf(taken: Taken[], limit: number): number | undefined {
  const times = taken.map(({ at }) => at).sort((a, b) => a - b);
  const last = times[times.length - limit];
  return last === undefined ? undefined : last + HOUR_MS;
}
