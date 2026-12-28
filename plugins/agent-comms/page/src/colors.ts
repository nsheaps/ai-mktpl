// A colour for each person, from the name: the same after a reload and on every device.

/** Hues for OKLCH. The user's own come from a list of their own. */
export const MINE = [255, 195, 300, 225];
export const OTHERS = [30, 145, 350, 75, 115, 10, 55, 165];

export function numberOf(name: string): number {
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.codePointAt(0)!) >>> 0;
  return sum;
}

export class Colors {
  private hues: Map<string, number>;

  constructor(
    saved: [string, number][] = [],
    private save: (hues: [string, number][]) => void = () => {},
  ) {
    this.hues = new Map(saved);
  }

  /** If the colour is taken in this call, whoever came later gets the next free one and keeps it. */
  hue(name: string, mine: boolean): number {
    const lower = name.toLowerCase();
    const key = (mine ? "me " : "other ") + lower;
    const known = this.hues.get(key);
    if (known !== undefined) return known;
    const list = mine ? MINE : OTHERS;
    const first = numberOf(lower) % list.length;
    const taken = new Set(this.hues.values());
    const order = [...list.slice(first), ...list.slice(0, first)];
    const hue = order.find((one) => !taken.has(one)) ?? order[0]!;
    this.hues.set(key, hue);
    this.save([...this.hues]);
    return hue;
  }

  clear(): void {
    this.hues.clear();
    this.save([]);
  }
}
