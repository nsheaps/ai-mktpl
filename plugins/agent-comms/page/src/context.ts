// How full a session's context is: in short for the line under the circle, in words for
// the tooltip and a screen reader.
import type { Context } from "./frames.ts";

const whole = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** 212,345 is "212k", 1,000,000 is "1M". */
export function short(tokens: number): string {
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${Math.round(tokens / 100_000) / 10}M`;
}

/** Seen is how much of the model's full size is used; only the words also
 *  say where the session compacts it. Undefined: not known, and nothing is guessed. */
export function fullness(context?: Context | null): { text: string; words: string } | undefined {
  const { used, size, compactsAt } = context ?? {};
  if (!whole(used) || !whole(size) || size === 0) return;
  const text = `${short(used)} of ${short(size)}`;
  const compacts = whole(compactsAt) && compactsAt > 0 && compactsAt < size;
  const end = compacts ? `. It is compacted at ${short(compactsAt)}` : "";
  return { text, words: `Context: ${text} tokens used${end}` };
}
