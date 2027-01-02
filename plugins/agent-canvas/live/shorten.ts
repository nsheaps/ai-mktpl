/** A line below an entry. `goes`: when there isn't enough room, those with 1 go first, then 2, and so on;
 *  with 0 it always stays. With `since` it's something in progress, and is counted when it's hidden. */
export type Line = { text: string; since: string; goes: number };

/** The lines without those that go up to `gone`. What is in progress is never hidden without a word: they
 *  are counted, and the one that has stood still longest says how long. */
export function without<T extends Line>(lines: T[], gone: number): (T | Line)[] {
  const hidden = lines.filter(({ goes }) => goes > 0 && goes <= gone);
  const busy = hidden.filter(({ since }) => since);
  // To say "and 1 more" in place of one line saves nothing.
  if (busy.length < 2) return lines.filter((one) => !hidden.includes(one) || busy.includes(one));
  const since = busy.map((one) => one.since).sort()[0]!;
  const kept = lines.filter((one) => !hidden.includes(one));
  return [...kept, { text: `and ${busy.length} more`, since, goes: 0 }];
}

/** The smallest step from 0 to `last` that fits, or else `last`. What fits still fits with fewer lines. */
export function firstThatFits(last: number, fits: (gone: number) => boolean): number {
  let [low, high] = [0, last];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (fits(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}
