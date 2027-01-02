// The first board as text, before it is anywhere to be seen: just the titles that would leave the
// Mac, with a mark where one may hold something private. The marks are guesses.
import { type Board, type State, STATES } from "./messages.ts";

const HEADINGS: Record<State, string> = {
  "in-progress": "In progress",
  blocked: "Blocked",
  next: "Next",
  done: "Done",
};

/** Written with a capital, but no person's or place's name. */
const HARMLESS = new Set(
  `agent api bun canvas cast chrome chromecast claude code comms docs english english's git github
  google mac macos mcp north readme slack star tv typescript webrtc
  monday tuesday wednesday thursday friday saturday sunday january february march april may june
  july august september october november december`.split(/\s+/),
);

export type Mark = { kind: "name" | "number" | "code"; text: string };

/** The names that macOS brings along. Without the file only capitals count. */
export const macNames = async (): Promise<Set<string>> => {
  const text = await Bun.file("/usr/share/dict/propernames")
    .text()
    .catch(() => "");
  return new Set(text.toLowerCase().split("\n").filter(Boolean));
};

export function marksIn(title: string, names: Set<string>): Mark[] {
  const marks: Mark[] = [];
  // Letters and digits mixed, as in a door code or a booking.
  let rest = title.replace(/[\p{L}\p{N}][\p{L}\p{N}_-]{5,}/gu, (text) => {
    if (!/\p{L}/u.test(text) || !/\p{N}/u.test(text)) return text;
    marks.push({ kind: "code", text });
    return " ";
  });
  rest = rest.replace(/\+?\p{N}(?:[\s()/.,:-]*\p{N}){3,}/gu, (text) => {
    marks.push({ kind: "number", text });
    return " ";
  });
  for (const { 0: text, index } of rest.matchAll(/\p{L}[\p{L}'’-]*/gu)) {
    const small = text.toLowerCase().replace(/['’]s$/, "");
    if (HARMLESS.has(small) || !/^\p{Lu}.*\p{Ll}/u.test(text)) continue;
    // The first word of a sentence has a capital anyway.
    const begins = /(?:^|[.:!?])[\s"'(]*$/.test(rest.slice(0, index));
    if (!begins || names.has(small)) marks.push({ kind: "name", text });
  }
  return marks;
}

export function preview(board: Pick<Board, "tasks" | "counts">, names: Set<string>): string {
  const lines: string[] = [];
  const marked: number[] = [];
  for (const state of STATES) {
    const these = board.tasks.filter((task) => task.state === state);
    if (these.length === 0) continue;
    const all = board.counts[state];
    const part = these.length < all ? `first ${these.length} of ${all}` : `${all}`;
    lines.push(`${HEADINGS[state]} (${part})`);
    for (const { number, title } of these) {
      lines.push(`  #${number} ${title}`);
      const marks = marksIn(title, names);
      if (marks.length === 0) continue;
      marked.push(number);
      lines.push(`      ^ ${marks.map(({ kind, text }) => `${kind}? "${text}"`).join(", ")}`);
    }
    lines.push("");
  }
  const count = board.tasks.length;
  if (count === 0) return "No task would be shown.";
  lines.push(
    `${count} title${count === 1 ? "" : "s"} would be shown, ${marked.length} with a mark. The marks are guesses: read every title.`,
  );
  if (marked.length > 0)
    lines.push(`To leave out all marked ones, add: --without ${marked.join(",")}`);
  lines.push(
    "Nothing was shown anywhere. A title that changes before the start isn't in this preview.",
  );
  return lines.join("\n");
}
