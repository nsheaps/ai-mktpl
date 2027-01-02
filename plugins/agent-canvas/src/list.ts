// The canvas's list of what is in progress and upcoming, made from the tasks of a session. Only reads.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { firstThatFits, without } from "../live/shorten.ts";
import { cleaned, read } from "./tasks.ts";

const USAGE = `Usage: canvas-list --tasks <folder of the tasks> --milestones <file.yaml> [--title <title>] [--lines <most>] [--check]
--check prints the tasks in progress that the list leaves out, and why. It ends with 1 if there are any.`;

/** The canvas takes no text over 2,000, and shows one line of it. */
const LONGEST = 200;

/** Plain words, no symbols: each one would have to be explained. */
const STAGES: Record<string, string> = {
  planning: "being planned",
  building: "being built",
  review: "being reviewed",
  testing: "being tested",
  merged: "merged, goes live next",
  online: "live",
};
/** What comes next isn't said when a line below says what it's waiting for. */
const stageOf = (task: Task) => {
  const words = STAGES[String(task.metadata?.stage)] ?? "working on";
  return waitingOf(task).length > 0 ? words.split(",")[0]! : words;
};

export type Milestone = { number: number; name: string; done?: boolean };
export type Task = {
  id: string;
  subject: string;
  description?: string;
  status: string;
  blockedBy?: string[];
  metadata?: Record<string, unknown>;
  /** When it last got further: `metadata.progress_at`, or else when its file last changed. */
  since: string;
};
type Line = { text: string; since?: string; goes?: number };
/** What goes when there isn't enough room. What isn't marked stays: the first task in progress and what
 *  waits for the user. What is most urgent (0️⃣) goes last. */
type Part = Line & {
  kind?: "next" | "third" | "second";
  urgent?: boolean;
  /** Belongs to the line before it, and goes with it. */
  tied?: boolean;
};
type Item = { icon: string; id: string; text: string; since?: string; sub?: Line[] };
export type List = {
  title: string;
  kind: "progress";
  sub: string;
  cols: { h: string; items: Item[] }[];
};

/** Names are compared without signs and capitals, so that a changed comma does no harm. */
const key = (name: unknown) =>
  String(name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** It still counts for its milestone. */
const hidden = ({ metadata }: Task) => metadata?.canvas === false;

/** When it last got further, as the one who works on it has said. A script that tidies up changes the file,
 *  too, so the file's own time says less. Without a zone, or in the future, it counts as not said. */
export function progressOf({ metadata }: Pick<Task, "metadata">, now = Date.now()): string {
  const said = metadata?.progress_at;
  if (
    typeof said !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(said)
  )
    return "";
  const at = Date.parse(said);
  return at <= now + 60_000 ? new Date(at).toISOString() : "";
}

const waits = ({ metadata }: Task) => metadata?.blocked_on === "user";

/** As it may stand on the canvas: one line of plain words. */
function plain(text: string): string {
  const letters = [
    ...cleaned(text)
      .replace(/\*\*|`/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  ];
  return letters.length > LONGEST ? `${letters.slice(0, LONGEST - 1).join("")}…` : letters.join("");
}

/** Nobody should have to guess what a symbol means. */
const withoutSigns = (text: string) =>
  text.replace(/[\d#*]\ufe0f?\u20e3|\p{Extended_Pictographic}\ufe0f?/gu, "");

/** The task in a few words: without its number, its signs and the wish it came from. */
function wordsOf({ id, subject, metadata }: Task): string {
  const own = typeof metadata?.line === "string" ? metadata.line : subject;
  const words = own
    .replace(new RegExp(`^(task )?#${id}\\b[:.]?\\s*`, "i"), "")
    .replace(/\s*\((wish|wishes|follow)[^)]*\)\s*$/, "");
  return plain(withoutSigns(words));
}

/** What it's waiting for right now, if whoever works on it has said so. Nothing is made up. */
function waitingOf({ metadata }: Task): Part[] {
  const said = metadata?.waiting_for;
  const words =
    typeof said === "string"
      ? plain(withoutSigns(said).replace(/^\s*wait(s|ing) for:?\s+/i, ""))
      : "";
  return words ? [{ text: `waiting for: ${words}`, tied: true }] : [];
}

/** The numbered steps of a description from the current one on, which has a hammer; two at most. */
function stepsOf(task: Task): Part[] {
  const { description = "", since } = task;
  const steps = description
    .split("\n")
    .flatMap((one) => /^\s*\d+[.)]\s+(.+)$/.exec(one)?.[1] ?? []);
  const now = steps.findIndex((one) => one.startsWith("🔨"));
  if (now < 0) return [];
  const text = (one: string) => plain(withoutSigns(one));
  const next = steps[now + 1];
  return [
    { text: `${stageOf(task)}: ${text(steps[now]!)}`, since },
    ...waitingOf(task),
    ...(next === undefined ? [] : [{ text: `🔜 next: ${text(next)}`, kind: "next" as const }]),
  ];
}

/** 0️⃣ in the subject is the most urgent; without a sign it comes last. */
const urgency = ({ subject }: Task) => Number(/(\d)\ufe0f?\u20e3/.exec(subject)?.[1] ?? 10);

const place = ({ metadata }: Task) => Number(metadata?.milestone_order ?? 1e6) || 0;

function linesOf(tasks: Task[], open: Set<string>): Part[] {
  // The most urgent first, then what changed last.
  const doing = tasks
    .filter(({ status }) => status === "in_progress")
    .sort((a, b) => urgency(a) - urgency(b) || b.since.localeCompare(a.since));
  // Its own line goes before its steps.
  const steps = (one: Task) => (one.metadata?.line === undefined ? stepsOf(one) : []);
  if (doing.length === 1 && !waits(doing[0]!)) {
    const both = steps(doing[0]!);
    if (both.length > 0) return both;
  }
  const lines = doing.flatMap((one, i): Part[] => {
    if (waits(one)) return [{ text: `👤 ${wordsOf(one)}`, since: one.since }];
    const [step] = steps(one);
    const line = step ?? { text: `${stageOf(one)}: ${wordsOf(one)}`, since: one.since };
    if (i === 0) return [line, ...waitingOf(one)];
    const kind = i === 1 ? "second" : "third";
    return [{ ...line, kind, urgent: urgency(one) === 0 }, ...waitingOf(one)];
  });
  const [next] = tasks
    .filter(
      ({ status, blockedBy = [] }) => status === "pending" && !blockedBy.some((id) => open.has(id)),
    )
    .filter((one) => !waits(one))
    .sort((a, b) => urgency(a) - urgency(b) || place(a) - place(b) || Number(a.id) - Number(b.id));
  if (next)
    lines.push({ text: `🔜 next: ${wordsOf(next)}`, kind: "next", urgent: urgency(next) === 0 });
  return lines;
}

/** Numbers the lines in the order in which they go: first the next ones, then the third tasks and those after
 *  them, then the second ones, each time from the least urgent milestone, and then those marked 0️⃣. */
function order(items: { parts: Part[]; urgent: number }[]): void {
  const from = items.toReversed().sort((a, b) => b.urgent - a.urgent);
  let last = 0;
  for (const urgent of [false, true])
    for (const kind of ["next", "third", "second"] as const)
      for (const { parts } of from)
        for (const part of parts.toReversed())
          if (part.kind === kind && (part.urgent ?? false) === urgent) part.goes = ++last;
  for (const { parts } of items)
    for (const [i, part] of parts.entries()) if (part.tied) part.goes = parts[i - 1]!.goes;
}

/** For a place that can't measure for itself: titles and lines are `most` at the most. */
function shorten(items: Item[], most: number): Item[] {
  if (most === Infinity) return items;
  const lines = (one: Item) =>
    (one.sub ?? []).map(({ text, since = "", goes = 0 }) => ({ text, since, goes }));
  const all = items.map(lines);
  const rows = (gone: number) => all.reduce((sum, one) => sum + 1 + without(one, gone).length, 0);
  const last = Math.max(0, ...all.flat().map(({ goes }) => goes));
  const gone = firstThatFits(last, (step) => rows(step) <= most);
  return items.map((one, i) => ({
    ...one,
    sub: without(all[i]!, gone).map((line) => plainly({ ...line, goes: 0 })),
  }));
}

const plainly = ({ text, since, goes }: Line): Line => ({
  text,
  ...(since && { since }),
  ...(goes && { goes }),
});

/** The numbers of the tasks in progress that the list leaves out, for each reason. */
export type Left = { without: string[]; unknown: string[]; done: string[]; untimed: string[] };

export function listFrom(
  tasks: Task[],
  milestones: Milestone[],
  title: string,
  most = Infinity,
): { list: List; left: Left } {
  const open = new Set(tasks.filter(({ status }) => status !== "completed").map(({ id }) => id));
  const known = new Map(
    milestones.flatMap((one) => [
      [key(one.name), one.number],
      [key(one.number), one.number],
    ]),
  );
  const of = new Map<number, Task[]>();
  const left: Left = { without: [], unknown: [], done: [], untimed: [] };
  for (const task of tasks) {
    const milestone = task.metadata?.milestone ?? undefined;
    const number = known.get(key(milestone));
    if (milestone !== undefined && number !== undefined)
      of.set(number, [...(of.get(number) ?? []), task]);
    else if (task.status === "in_progress" && !hidden(task))
      left[milestone === undefined ? "without" : "unknown"].push(task.id);
  }
  const doing: { item: Item; parts: Part[]; urgent: number }[] = [];
  const next: Item[] = [];
  for (const { number, name, done } of [...milestones].sort((a, b) => a.number - b.number)) {
    const own = of.get(number) ?? [];
    const now = own.filter(({ status }) => status === "in_progress");
    if (done) left.done.push(...now.filter((one) => !hidden(one)).map(({ id }) => id));
    if (done || (own.length > 0 && own.every(({ status }) => status === "completed"))) continue;
    const item = { id: String(number), text: plain(name) };
    left.untimed.push(...now.filter((one) => !hidden(one) && !progressOf(one)).map(({ id }) => id));
    if (now.length === 0) {
      next.push({ icon: "🔜", ...item });
      continue;
    }
    // One that says when it got further goes before those that only have their file's time.
    const said = now.filter((one) => progressOf(one));
    const since = (said.length > 0 ? said : now)
      .map((one) => one.since)
      .sort()
      .at(-1)!;
    doing.push({
      item: { icon: "spin", ...item, since },
      parts: linesOf(
        own.filter((one) => !hidden(one)),
        open,
      ),
      urgent: Math.min(...now.map(urgency)),
    });
  }
  order(doing);
  const items = doing.map(({ item, parts }) => ({ ...item, sub: parts.map(plainly) }));
  const cols = [
    { h: "In progress", items: shorten(items, most) },
    { h: "Upcoming", items: next },
  ];
  return { list: { title, kind: "progress", sub: "", cols }, left };
}

function isTask(value: unknown): value is Task {
  const { id, subject, status } = (value ?? {}) as Record<string, unknown>;
  return (
    [id, subject, status].every((one) => typeof one === "string") && /^\d+$/.test(id as string)
  );
}

export async function main(args: string[]): Promise<number> {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: {
      tasks: text,
      milestones: text,
      title: text,
      lines: text,
      check: { type: "boolean" },
    },
  });
  if (!values.tasks || !values.milestones) {
    console.error(USAGE);
    return 1;
  }
  const most = Number(values.lines ?? Infinity);
  if (!(most >= 1)) {
    console.error("--lines takes a number, such as 30.");
    return 1;
  }
  const folder = values.tasks;
  const found = Bun.YAML.parse(await readFile(values.milestones, "utf8")) as {
    milestones: Milestone[];
  };
  const stored = (await read(folder)).filter(isTask);
  const tasks = await Promise.all(
    stored.map(async (one) => {
      const { mtime } = await stat(join(folder, `${one.id}.json`));
      return { ...one, since: progressOf(one) || mtime.toISOString() };
    }),
  );
  const { list, left } = listFrom(
    tasks,
    found.milestones,
    values.title ?? "What we're working on",
    most,
  );
  if (values.check) {
    const say = (ids: string[], why: string) => {
      if (ids.length > 0)
        console.log(`In progress, but ${why}: ${ids.map((id) => `#${id}`).join(", ")}`);
    };
    say(left.without, "without a milestone");
    say(left.unknown, "with a milestone that isn't in the file");
    say(left.done, "with a milestone that is done");
    say(left.untimed, "without a right metadata.progress_at, so its age is that of its file");
    return Object.values(left).some(({ length }) => length > 0) ? 1 : 0;
  }
  console.log(JSON.stringify(list));
  return 0;
}
