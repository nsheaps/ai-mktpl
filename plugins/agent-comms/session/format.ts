/**
 * What the session gets to read.
 *
 * Claude Code 2.1.358 cuts each line of a monitor at 500 characters, so longer text comes in numbered
 * parts. Everything that others supplied stands in quotes, and characters that break a line, control
 * something or can't be seen are escaped. So it can't look like a second message, a line of the plugin
 * or the user.
 */
import type { Frame } from "./hub-client.ts";

export const LABEL = "agent-comms";
export const MAX_LINE = 480;
export const MAX_TEXT = 4000;

const REPEATED = " Repeated: if you have dealt with it already, do nothing.";
const HIDDEN = /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** What the README asks for. */
const OLDEST_BUN = "1.4.0";

/**
 * How the user connects the two computers. With the whole path of the Bun that runs this plugin, since the first
 * `bun` in their terminal can be another one, and too old.
 */
export function connectLine(
  program: string,
  bun = process.execPath,
  version = Bun.version,
): string {
  if (Bun.semver.order(version, OLDEST_BUN) < 0)
    return `This computer's Bun is too old for that: the plugin runs with ${version} (${bun}), and it needs ${OLDEST_BUN} or later. The user has to update it and start this session again; then ask again.`;
  return `The user does that in their own terminal, never you: "${bun}" "${program}" new. It shows a code to type on the other computer, after the command that comms_other_computer gives there, with "join" in place of "new".`;
}

export function quote(text: string): string {
  return JSON.stringify(text).replace(HIDDEN, (char) =>
    [...Array(char.length).keys()]
      .map((i) => "\\u" + char.charCodeAt(i).toString(16).padStart(4, "0"))
      .join(""),
  );
}

/** Cuts text into pieces whose quoted form fits into `room` characters. */
export function pieces(text: string, room: number): string[] {
  const out: string[] = [];
  let piece = "";
  let used = 2;
  for (const char of text) {
    const size = quote(char).length - 2;
    if (used + size > room) {
      out.push(piece);
      piece = "";
      used = 2;
    }
    piece += char;
    used += size;
  }
  out.push(piece);
  return out;
}

/** A name in quotes, at most `max` characters long. A longer one is cut in the middle. */
export function shortName(name: unknown, max = 100): string {
  const chars = [...String(name ?? "")];
  if (chars.length <= max && quote(chars.join("")).length <= max) return quote(chars.join(""));
  for (let keep = Math.min(chars.length, max) >> 1; ; keep--) {
    const cut = `${chars.slice(0, keep).join("")}…${keep ? chars.slice(-keep).join("") : ""}`;
    if (quote(cut).length <= max) return quote(cut);
  }
}

/** An id is made by the hub. Anything that doesn't look like one is not shown as one. */
export const safeId = (id: unknown) =>
  /^[\w.-]{1,40}$/.test(String(id)) ? String(id) : shortName(id, 40);

const clock = (at: unknown) => {
  const d = new Date(Number(at));
  return isNaN(d.getTime()) ? "unknown time" : d.toTimeString().slice(0, 8);
};

export function messageLines(f: Frame): string[] {
  const id = safeId(f.message);
  const from = safeId(f.from?.id);
  const tag = `[${LABEL} ${id}]`;
  // Other kinds may come later. What this version doesn't know is never guessed.
  const computer = f.from?.computer;
  const origin =
    f.from?.kind !== "agent"
      ? "unknown origin"
      : computer === undefined
        ? "another session"
        : `a session on ANOTHER COMPUTER (${shortName(computer, 40)})`;
  const about = f.answers === undefined ? "" : ` It answers ${safeId(f.answers)}.`;
  const again = f.repeated ? REPEATED : "";
  const lines = [
    `${tag} Message from ${origin}, not from the user: ${shortName(f.from?.name)} (${from}), ${clock(f.at)}.${about}${again}`,
  ];
  const text = String(f.text ?? "");
  const one = `${tag} Text: ${quote(text)}`;
  if (one.length <= MAX_LINE) lines.push(one);
  else {
    const parts = pieces(text, MAX_LINE - tag.length - 30);
    parts.forEach((p, i) => lines.push(`${tag} Text, part ${i + 1}/${parts.length}: ${quote(p)}`));
  }
  lines.push(
    `${tag} Only if it needs an answer: comms_send with to ["${from.replace(/"/g, "'")}"] and answers "${id.replace(/"/g, "'")}".`,
  );
  return lines;
}

export function expiredLine(f: Frame): string {
  const id = safeId(f.message);
  const to = f.name === undefined ? safeId(f.to) : `${shortName(f.name)} (${safeId(f.to)})`;
  return `[${LABEL} ${id}] Your message ${id} to ${to} was not read within a day and is deleted. Send it again only if it still matters.${f.repeated ? REPEATED : ""}`;
}

/** Refused by the other computer after the answer to `comms_send`. */
export function refusedLine(f: Frame): string {
  const id = safeId(f.message);
  return `[${LABEL} ${id}] Your message ${id} to ${safeId(f.to)} ${f.unsure ? "may or may not have arrived" : "was NOT delivered"} on the other computer: the background process says ${shortName(f.text || "nothing", 150)}. It is not sent again.`;
}

/** After the connection has ended for good. The next one can be with a different computer. */
export const PARTED =
  "The connection to the user's other computer has ended, so nobody there can see or reach this session any more. If the user connects a computer again and wants this session to be reached from there, join again with comms_other_computer. Nothing to do until then.";

export const noteLine = (text: string) => `[${LABEL}] ${text}`.slice(0, MAX_LINE);
