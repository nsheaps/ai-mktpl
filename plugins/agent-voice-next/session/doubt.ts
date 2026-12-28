/**
 * Replies that were played to their end although the user may not have heard them. The hub sends them only
 * along with the user's next words, so they never wake the session. This is a hint and no more: "not heard" is for
 * what is certain.
 */
import { pieces, quote, tagOf } from "./format.ts";
import type { Frame } from "./hub-client.ts";

/** What the page saw. None of it proves that nothing was heard. */
const REASONS: [why: string, words: string][] = [
  ["stopped", "the sound stopped for a while"],
  ["delay", "the delay of the sound jumped"],
  ["devices", "the microphone or the output changed"],
];
/** The hub sends so many characters at most; with fewer, the text is over. */
const CUT_AT = 80;

/** What the session has been told before, so that it isn't explained again. */
export type Told = {
  /** The one about the page in the background. */
  background?: boolean;
  /** The reasons of the last reply that was perhaps not heard, if nothing else came after it. Empty: none named. */
  reasons?: string;
};
export type Doubt = { line: string; told: Told };

const nameOf = (entry: unknown) =>
  /^e-\d{1,9}$/.test(String(entry)) ? String(entry) : "(no number)";
const listOf = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const repliesIn = (turn: Frame[], field: string) =>
  turn.flatMap((f) => listOf(f[field])).filter((u) => u?.entry !== undefined);

/** With the phone in a pocket this is nearly every reply, and the page can't tell whether the sound came through. */
const isBackground = ({ why }: any) => listOf(why).length === 1 && why[0] === "hidden";
const reasonsOf = ({ why }: any) =>
  REASONS.filter(([name]) => listOf(why).includes(name))
    .map(([, words]) => words)
    .join(" and ");
const before = (all: any[]) => (all.length > 1 ? ` and ${all.length - 1} before it` : "");

function beginningOf({ text }: any): string {
  const whole = String(text ?? "");
  if (!whole.trim()) return "";
  const beginning = pieces(whole.trim(), 100)[0]!;
  const goesOn = beginning !== whole.trim() || [...whole].length >= CUT_AT ? " …" : "";
  return ` (${quote(beginning + goesOn)})`;
}

/** One line for all of the turn, or nothing. */
export function doubtOf(turn: Frame[], told: Told = {}): Doubt | undefined {
  const certain = new Set(repliesIn(turn, "unheard").map((u) => String(u.entry)));
  // The same words can be there twice. The hub's order is kept: oldest first.
  const replies = new Map<string, any>();
  for (const u of repliesIn(turn, "doubt"))
    if (!certain.has(String(u.entry))) replies.set(String(u.entry), u);
  if (!replies.size) return undefined;

  const tag = tagOf(turn.at(-1)!);
  const background = [...replies.values()].filter(isBackground);
  const others = [...replies.values()].filter((u) => !isBackground(u));
  if (!others.length) {
    const reply = nameOf(background.at(-1).entry);
    const more = before(background);
    const line = told.background
      ? `${tag} ${reply}${more} too, in the background.`
      : `${tag} Your reply ${reply}${beginningOf(background.at(-1))}${more} ${more ? "were" : "was"} played with the page in the background. Repeat ${more ? "them" : "it"} only if the user asks or clearly missed ${more ? "them" : "it"}.`;
    return { line, told: { background: true } };
  }

  const newest = others.at(-1);
  const same = others.every((u) => reasonsOf(u) === reasonsOf(newest));
  const reasons = same ? reasonsOf(newest) : "";
  const reply = nameOf(newest.entry);
  const also = background.length
    ? ` In the background: ${nameOf(background.at(-1).entry)}${before(background)}.`
    : "";
  const line =
    told.reasons === reasons
      ? `${tag} Perhaps not heard either${reasons ? ", same reason" : ""}: ${reply}${before(others)}.${also}`
      : `${tag} Perhaps not heard${reasons ? `, because ${reasons}` : ""}: your reply ${reply}${beginningOf(newest)}${before(others)}. If the user's words don't show that they heard it, say what matters again in short. Don't ask whether they heard it.${also}`;
  return { line, told: { ...told, reasons } };
}
