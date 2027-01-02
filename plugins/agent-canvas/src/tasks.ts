// The task list of one session, from the folder in which Claude Code keeps it. Only reads.
import { watch } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Board, type State, STATES, type Task } from "./messages.ts";

/** A Cast message holds 64 KiB, so a list has an end: these many of each kind, and so long a title. */
const MOST: Record<State, number> = { "in-progress": 30, blocked: 20, next: 30, done: 12 };
const LONGEST = 120;

export function folderOf(session: string): string {
  if (!/^[\w-]{1,100}$/.test(session)) throw new Error("That is not the id of a session.");
  return join(homedir(), ".claude/tasks", session);
}

type Stored = { id: string; subject: string; status: string; blockedBy: string[] };

function stored(value: unknown): Stored | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { id, subject, status, blockedBy } = value as Record<string, unknown>;
  if (typeof id !== "string" || !/^\d{1,6}$/.test(id)) return undefined;
  if (typeof subject !== "string" || typeof status !== "string") return undefined;
  return { id, subject, status, blockedBy: Array.isArray(blockedBy) ? blockedBy.map(String) : [] };
}

/** Devices of the network at home: numbers, as in 192.168.1.2:80/x or fe80::1, and names. */
const DEVICES = [
  /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\w)(?::\d+)?(?:\/\S*)?/g,
  /(?<![\w:])(?:f[cde][0-9a-f]{2}:[0-9a-f:]+|(?:[0-9a-f]{1,4}:{1,2}){3,7}[0-9a-f]{1,4})(?!\w)/gi,
  /\b(?:localhost|(?:[\w-]+\.)+(?:local|lan|home|internal|localdomain|home\.arpa|fritz\.box))(?![\w-]|\.\w)(?::\d+)?(?:\/\S*)?/gi,
];
const PATHS =
  /(?<![\w/.])(?:~[\w-]*|\$\{?HOME\}?|\/(?:Users|home|private|tmp|var|etc|opt|usr|Volumes|Library|Applications))\/\S*/g;

/** Links, addresses and places on this Mac never leave it. */
export const cleaned = (text: string): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "(link)")
    .replace(/[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g, "(email address)")
    .replace(DEVICES[0]!, "(address)")
    .replace(DEVICES[1]!, "(address)")
    .replace(DEVICES[2]!, "(address)")
    .replace(PATHS, "(path)")
    // Also without https: example.com/x. After the email addresses, or half of one would stay.
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/|\?(?=\S))\S*/gi, "(link)")
    .trim();

/** The number stands beside the title, so it isn't said twice. */
function titleOf({ id, subject }: Stored): string {
  const plain = cleaned(subject);
  const title = plain.replace(new RegExp(`^(task )?#${id}\\b[:.]?\\s*`, "i"), "") || plain;
  const letters = [...title];
  return letters.length > LONGEST ? `${letters.slice(0, LONGEST - 1).join("")}…` : title;
}

/** Titles that may be shown, by number. */
type Known = Map<string, string>;

/** Those on the first board. What a long list leaves out there, nobody has seen. */
export function titlesOnFirst(values: unknown[], without: number[]): Known {
  const shown = new Set(boardFrom(values, without).tasks.map((task) => task.number));
  const all = values.map(stored).filter((one) => one !== undefined);
  return new Map(
    all.filter(({ id }) => shown.has(Number(id))).map(({ id, subject }) => [id, subject]),
  );
}

/** With `known`, a title that isn't in it stays on the Mac. */
export function boardFrom(
  values: unknown[],
  without: number[] = [],
  known?: Known,
): Pick<Board, "tasks" | "counts"> {
  const shownTitle = (one: Stored) => {
    if (!known || known.get(one.id) === one.subject) return titleOf(one);
    return "(title not shown)";
  };
  const every = values.map(stored).filter((one) => one !== undefined);
  // One that is left out can still block another.
  const open = new Set(every.filter(({ status }) => status !== "completed").map(({ id }) => id));
  const all = every.filter(({ id }) => !without.includes(Number(id)));
  const stateOf = ({ status, blockedBy }: Stored): State | undefined => {
    if (status === "completed") return "done";
    if (status === "in_progress") return "in-progress";
    if (status !== "pending") return undefined;
    return blockedBy.some((id) => open.has(id)) ? "blocked" : "next";
  };
  const tasks: Task[] = [];
  const counts = { "in-progress": 0, blocked: 0, next: 0, done: 0 };
  for (const state of STATES) {
    const these = all
      .filter((one) => stateOf(one) === state)
      .map((one) => ({ number: Number(one.id), title: shownTitle(one), state }))
      // What was done last is the most interesting of what is done.
      .sort((a, b) => (state === "done" ? b.number - a.number : a.number - b.number));
    counts[state] = these.length;
    tasks.push(...these.slice(0, MOST[state]));
  }
  return { tasks, counts };
}

export async function read(folder: string): Promise<unknown[]> {
  const names = (await readdir(folder)).filter((name) => /^\d+\.json$/.test(name));
  return Promise.all(
    names.map((name) =>
      Bun.file(join(folder, name))
        .json()
        // Just being written, or just deleted. The next look has it.
        .catch(() => undefined),
    ),
  );
}

const readFirst = (folder: string) =>
  read(folder).catch(() => {
    // The error itself would name the folder, and with it the session.
    throw new Error("There is no task list for that session.");
  });

/** What `follow` would begin with. */
export const firstBoard = async (folder: string, without: number[]) =>
  boardFrom(await readFirst(folder), without);

/** Calls `changed` now and after each change that can be seen on the page. */
export async function follow(
  folder: string,
  { without, titlesOfNew }: { without: number[]; titlesOfNew: boolean },
  changed: (board: Pick<Board, "tasks" | "counts">) => void,
): Promise<() => void> {
  let before = "";
  const first = await readFirst(folder);
  const known = titlesOfNew ? undefined : titlesOnFirst(first, without);
  const look = async (values?: unknown[]) => {
    const board = boardFrom(values ?? (await read(folder)), without, known);
    const now = JSON.stringify(board);
    if (now === before) return;
    before = now;
    changed(board);
  };
  await look(first);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void look().catch(() => {}), 150);
  };
  const watcher = watch(folder, soon);
  watcher.on("error", () => {});
  // In case the system doesn't report a change.
  const again = setInterval(soon, 10_000);
  return () => {
    watcher.close();
    clearTimeout(timer);
    clearInterval(again);
  };
}
