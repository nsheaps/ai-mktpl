import { inWords } from "./numbers.ts";

/** Tells the session's own voice, picked up by the microphone, from words of the user. */

export const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[’']/g, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** One of these is meant for the session, even alone over a reply, unless the reply has it there. */
const STOP = new Set(
  "stop wait no not dont never hold hey hang sorry actually but instead".split(" "),
);

/**
 * One or two words over a reply, while the sound goes on: often a reply that is only half heard so
 * far. Only a word like "stop" is clear at once.
 */
export function unclear(text: string): boolean {
  const list = words(text);
  return list.length <= 2 && !list.some((word) => STOP.has(word));
}

/** Meant for the session, even alone: no certainty is asked for. */
export const isStop = (text: string) => words(text).some((word) => STOP.has(word));

/** What begins with one of these is never left out. */
const HALT = new Set("stop no not wait dont".split(" "));
const QUESTION = new Set("why what how who when where which".split(" "));
const ANSWER = new Set([...STOP, ..."yes yeah yep okay ok nope".split(" ")]);

export type Own = {
  /** What was heard, whole, or nothing if all of it is an echo. A missing "not" is worse. */
  text: string;
  /** All or a part of it may be the reply. */
  doubt: boolean;
  /** Clear enough to stop the reply at once. */
  clear: boolean;
};

/**
 * Tells what the user said from an echo of the reply. An echo is a copy of one stretch of the
 * reply, in its order. Somebody who interrupts uses words of the reply, too, but adds others or
 * puts them in another order. So it is an echo only if nearly all of it fits one stretch.
 *
 * `playing` are the words of the last seconds, `now` those of just this moment. Up to three words
 * are an echo only if they were played just now: "the first one" is how people answer.
 */
export function withoutEcho(heard: string, playing: string, now?: string): Own {
  const list = plain(heard);
  const { echo, stop, own, some, shared } = compare(list, plain(playing));
  if (!echo)
    return { text: heard, doubt: shared || (some && own < 3 && !stop), clear: stop || own >= 3 };
  // Somebody may mean it, also in the words of the reply. A scrap of echo is the smaller harm.
  const halt = HALT.has(list[0]!);
  if (once(list, plain(playing)).length > 3)
    return { text: halt ? heard : "", doubt: halt, clear: false };
  if (now === undefined) return { text: heard, doubt: true, clear: false };
  if (!compare(list, plain(now)).echo)
    return { text: heard, doubt: false, clear: list.some((word) => STOP.has(word)) };
  const answer = halt || (list.length <= 2 && list.some((word) => ANSWER.has(word)));
  return { text: answer ? heard : "", doubt: answer, clear: false };
}

/**
 * The recogniser gets into loops over a reply: "name of the name of the" is "name of the". Only
 * for words that the reply has in this order: "stop it, stop it" is somebody who means it.
 */
function once(list: string[], said: string[]): string[] {
  const reply = ` ${said.join(" ")} `;
  const left: string[] = [];
  for (const word of list) {
    left.push(word);
    for (let n = 2; n * 2 <= left.length; n++) {
      const group = left.slice(-n);
      const twice = group.join(" ") === left.slice(-2 * n, -n).join(" ");
      if (!twice || group.some((one) => ANSWER.has(one))) continue;
      if (reply.includes(` ${group.join(" ")} `)) left.splice(-n);
    }
  }
  return left;
}

function compare(all: string[], said: string[]) {
  const list = once(all, said);
  if (said.length === 0 || list.length === 0)
    return { echo: false, stop: true, own: list.length, some: false, shared: false };
  const { cost, marks } = fit(list, said);
  const answers = marks[0] === false && ANSWER.has(list[0]!); // "Yes, delete the folder."
  const strange = runs(marks, false);
  const own = strange.flatMap(([from, to]) => list.slice(from, to));
  const stop = own.some((word) => STOP.has(word));
  // One real word may be misheard, in a long text two. "Three people" for "two people at seven" is
  // a correction, and with it comes another word: "I said".
  const strong = own.filter((word) => !SMALL.has(word));
  const real = strong.length;
  const moved = strong.some((word) => said.includes(word)); // in another order than in the reply
  const few = real <= 1 + Math.floor(list.length / 12) && own.length < list.length / 2;
  const fits = few && list.length > 2 && cost <= list.length * MISHEARD;
  const asks = own.some((word) => QUESTION.has(word)); // "Why is the lock file missing?"
  const echo = own.length === 0 || (!stop && !asks && !moved && !answers && fits);
  return {
    echo,
    stop,
    own: own.length,
    some: marks.includes(true),
    shared: runs(marks, true).some(([from, to]) => to - from >= 3),
  };
}

/** Cost for each word up to which it is still a copy, see `fit`. */
const MISHEARD = 0.5;
const SMALL = new Set("a an the and or of in on at to is it that this".split(" "));

/** Numbers in words, because the recogniser writes "10 past 8" for "ten past eight". */
const plain = (text: string) =>
  words(text).flatMap((word) =>
    /^\d{1,6}$/.test(word) ? inWords(Number(word)).split(/[ -]/) : [word],
  );

/** "branches" for "branch", "stop" for "start": what the recogniser makes of a word half heard. */
function alike(a: string, b: string): boolean {
  if (a.length < 3 || b.length < 3) return false;
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return same >= 2 && same * 2 >= Math.max(a.length, b.length) - 1;
}

const [ALIKE, STRANGE, SKIPPED] = [0.25, 1, 0.25];

/** The cheapest way to read `heard` as one stretch of `said`. `marks`: which words fit. */
function fit(heard: string[], said: string[]): { cost: number; marks: boolean[] } {
  type Step = { cost: number; from?: Step; fits: boolean[] };
  const better = (a: Step, b: Step) => (b.cost < a.cost ? b : a);
  const step = (from: Step, cost: number, fits: boolean[] = []): Step => ({
    cost: from.cost + cost,
    from,
    fits,
  });
  const rows: Step[][] = [said.concat("").map(() => ({ cost: 0, fits: [] }))];
  for (let i = 1; i <= heard.length; i++) {
    const row: Step[] = [step(rows[i - 1]![0]!, STRANGE, [false])];
    const word = heard[i - 1]!;
    for (let j = 1; j <= said.length; j++) {
      const other = said[j - 1]!;
      const before = rows[i - 1]![j - 1]!;
      let best = step(rows[i - 1]![j]!, STRANGE, [false]);
      best = better(best, step(row[j - 1]!, SKIPPED));
      best = better(best, step(before, STRANGE, [false]));
      if (word === other) best = better(best, step(before, 0, [true]));
      // Only beside a word that is the same: "stop" alone is never an echo of "start".
      else if (alike(word, other) && (heard[i - 2] ?? "-") === said[j - 2])
        best = better(best, step(before, ALIKE, [true]));
      else if (alike(word, other) && (heard[i] ?? "-") === said[j])
        best = better(best, step(before, ALIKE, [true]));
      // "to morrow" for "tomorrow", and the other way round.
      if (i > 1 && heard[i - 2]! + word === other)
        best = better(best, step(rows[i - 2]![j - 1]!, 0, [true, true]));
      if (j > 1 && said[j - 2]! + other === word)
        best = better(best, step(rows[i - 1]![j - 2]!, 0, [true]));
      row.push(best);
    }
    rows.push(row);
  }
  const end = rows.at(-1)!.reduce(better);
  const marks: boolean[] = [];
  for (let at: Step | undefined = end; at; at = at.from) marks.unshift(...at.fits);
  return { cost: end.cost, marks };
}

function runs(marks: boolean[], wanted: boolean): [number, number][] {
  const found: [number, number][] = [];
  for (let i = 0; i < marks.length; i++) {
    if (marks[i] !== wanted) continue;
    const from = i;
    while (i < marks.length && marks[i] === wanted) i++;
    found.push([from, i]);
  }
  return found;
}
