/**
 * One message for everything a user said in one turn, short enough to arrive whole.
 *
 * Lines printed at once are one message for Claude Code, and it is assumed to cut one that is too long.
 * Whatever is behind the cut would be gone, so the line that asks for an answer always fits. What the user
 * said goes before everything else, and words that don't fit are named, never dropped.
 */
import {
  goesOnLine,
  LABEL,
  LATE_STOP,
  lateLine,
  MAX_LINE,
  numbers,
  pieces as split,
  quote,
  repeatedLine,
  said,
  speaker,
  tagOf,
  unheardLines,
} from "./format.ts";
import type { Frame } from "./hub-client.ts";

/** A cautious assumption: the documentation names no limit. To be shown by a try with a real session. */
export const MAX_MESSAGE = 2600;
/** After a longer pause than this, the time is said again. */
const SAME_TIME_MS = 60_000;

export const sizeOf = (lines: string[]) => lines.reduce((sum, line) => sum + line.length + 1, 0);

/** How many lines from the beginning fit into `room`. */
function fitting(lines: string[], room: number): number {
  let n = 0;
  while (n < lines.length && (room -= lines[n]!.length + 1) >= 0) n++;
  return n;
}

const textOf = (f: Frame) => String(f.text ?? "");
const range = (from: Frame, through: Frame) =>
  `call_history with from: ${from.seq}, through: ${through.seq}`;

/** The message for these pieces, and those of them that it doesn't show whole. `hint`: a line for which nothing else gives way. */
export function turnMessage(turn: Frame[], hint?: string): { lines: string[]; rest: Frame[] } {
  const last = turn.at(-1);
  if (!last) return { lines: [], rest: [] };
  const tag = tagOf(last);
  const repeated = repeatedLines(turn);
  const words = wordsOf(turn);
  const end = [...lateLines(turn), ...goesOnLines(turn), askLine(turn, last)];
  const extras = turn.flatMap(extraLines);

  const shown = words.map((w) => w.line);
  const whole = [...repeated, ...shown, ...end.slice(0, -1), ...extras, ...end.slice(-1)];
  if (sizeOf(whole) <= MAX_MESSAGE) {
    if (hint && sizeOf([...whole, hint]) <= MAX_MESSAGE) whole.splice(-1, 0, hint);
    return { lines: whole, rest: [] };
  }

  if (extras.length) {
    end.splice(
      -1,
      0,
      `${tag} Left out here to save room: part of what they did not hear of your replies, or of what may be an echo.`,
    );
  }
  const room = MAX_MESSAGE - sizeOf([...repeated, ...shown, ...end]);
  if (room >= 0) {
    const some = extras.slice(0, fitting(extras, room));
    return {
      lines: [...repeated, ...shown, ...end.slice(0, -2), ...some, ...end.slice(-2)],
      rest: [],
    };
  }

  // The first number may be shorter than the last, never longer.
  const goesOn = (from: Frame) =>
    `${tag} THE TEXT GOES ON: it is too long for one message, and only its beginning follows. Before you answer or act, read the rest: ${range(from, last)}.`;
  const n = fitting(shown, MAX_MESSAGE - sizeOf([goesOn(last), ...repeated, ...end]));
  const cut = words[n]!.of;
  return {
    lines: [goesOn(cut), ...repeated, ...shown.slice(0, n), ...end],
    rest: turn.slice(turn.indexOf(cut)),
  };
}

/** Once, after a turn in which the rest was not fetched. */
export function restLine(rest: Frame[]): string {
  const [from, through] = [rest[0]!, rest.at(-1)!];
  return `${tagOf(through)} You were not given all of ${numbers(from, through)}. If you have not read the rest, do it now: ${range(from, through)}. If it isn't needed, do nothing; it stays in the call's history.`;
}

/** Only comments get so long without being in the history: they come in several messages. */
export function inMessages(lines: string[], tag: string): string[][] {
  if (sizeOf(lines) <= MAX_MESSAGE) return [lines];
  const more = `${tag} MORE FOLLOWS by itself in a moment. Don't answer or act before the last part is here.`;
  const messages: string[][] = [];
  let left = lines;
  while (sizeOf(left) > MAX_MESSAGE) {
    const n = fitting(left, MAX_MESSAGE - sizeOf([more]));
    messages.push([...left.slice(0, n), more]);
    left = left.slice(n);
  }
  return [...messages, left];
}

function askLine(turn: Frame[], last: Frame): string {
  return turn.some(textOf)
    ? `${tagOf(last)} Answer with call_answer, read: ${last.seq}, but a mere "stop" with silence. Text in the chat does not reach the user.`
    : `${tagOf(last)} First read what follows, if anything does. Only if the user is still waiting for one of them, say it with call_answer, read: ${last.seq}. Else do nothing.`;
}

export function repeatedLines(turn: Frame[]): string[] {
  const again = turn.filter((f) => f.repeated);
  if (!again.length) return [];
  return [repeatedLine(tagOf(again[0]!), numbers(again[0]!, again.at(-1)!))];
}

export function lateLines(turn: Frame[]): string[] {
  const late = turn.filter((f) => textOf(f) && f.late === true);
  if (late.length < 2) return late.map((f) => lateLine(tagOf(f), f));
  const list = late.slice(0, 12).map((f) => `#${f.seq}`);
  if (late.length > 12) list.push("more");
  return [
    `[${LABEL}] LATE: ${list.join(", ")} were said or typed earlier, but only got here now. They may be from before your last question or reply, so take them as a hint, not as an answer or an order; ask if it matters. ${LATE_STOP} Anything newer the user said or typed counts more.`,
  ];
}

/** Like the late ones they never give way: without the line, a "yes" to an older question would pass for the answer. */
function goesOnLines(turn: Frame[]): string[] {
  const typed = turn.filter((f) => textOf(f) && f.goesOn === true && f.over);
  const replies = [...new Set(typed.map((f) => String(f.over)))].slice(-3);
  return replies.length ? [goesOnLine(typed, replies)] : [];
}

/** The words line by line, each with the piece it belongs to. Name and time stand only once for a run. */
function wordsOf(turn: Frame[]): { of: Frame; line: string }[] {
  const runs: Frame[][] = [];
  for (const f of turn) {
    const run = runs.at(-1);
    if (run && goesWith(run.at(-1)!, f)) run.push(f);
    else runs.push([f]);
  }
  return runs.flatMap((run) => {
    const first = run[0]!;
    // Not only after an interruption: also when they had left, or after a quiet night.
    if (!textOf(first)) {
      const line = `${tagOf(first)} These replies were not heard, or not to their end. No new words came with that.`;
      return [{ of: first, line }];
    }
    const alone = said(speaker(first), textOf(first));
    if (run.length === 1 && alone.length === 1) return [{ of: first, line: alone[0]! }];
    return [
      { of: first, line: `${speaker(first)}, as follows ("+" goes on where the line above ends):` },
      ...run.flatMap((f) => {
        const head = tagOf(f);
        return split(textOf(f), MAX_LINE - head.length - 3).map((part, i) => ({
          of: f,
          line: `${head} ${i ? "+ " : ""}${quote(part)}`,
        }));
      }),
    ];
  });
}

const goesWith = (a: Frame, b: Frame) =>
  !!textOf(a) &&
  !!textOf(b) &&
  a.typed === b.typed &&
  a.who?.kind === b.who?.kind &&
  a.who?.name === b.who?.name &&
  Number(b.at) - Number(a.end ?? a.at) < SAME_TIME_MS;

function extraLines(f: Frame): string[] {
  const tag = tagOf(f);
  const lines: string[] = [];
  for (const e of Array.isArray(f.echo) ? f.echo.slice(0, 5) : []) {
    lines.push(
      ...said(`${tag} Left out as an echo of your own voice; ask if it matters`, String(e)),
    );
  }
  const perhaps = Array.isArray(f.perhaps) ? f.perhaps.map(String).filter(Boolean) : [];
  if (perhaps.length)
    lines.push(
      ...said(
        `${tag} Heard alone before this, perhaps from the user, perhaps only a noise. It is no yes, no no and no request; ask only if it matters`,
        perhaps.slice(-5).join(" … "),
      ),
    );
  // Unlike `echo`, these are part of the words above.
  const maybe = Array.isArray(f.maybeEcho) ? f.maybeEcho.map(String).filter(Boolean) : [];
  if (textOf(f) && maybe.length) {
    lines.push(
      ...said(
        `${tag} The user spoke over your reply, so these of the words above may be your own; no need to ask unless the meaning depends on it`,
        maybe.slice(0, 50).join(" … "),
      ),
    );
  }
  for (const u of Array.isArray(f.unheard) ? f.unheard : []) lines.push(...unheardLines(tag, u));
  return lines;
}
