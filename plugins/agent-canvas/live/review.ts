// What the live page shows: its form, and the check that both sides make. What doesn't fit is refused
// as a whole, so the last good view stays.

export type Mark = "spin" | string;
export type Sub = { mark: Mark; text: string };
export type Helper = { id: string; state: "working" | "idle" };
export type More = { href: string; note: string; level: number };
export type Entry = {
  id: string;
  text: string;
  /** Before the text: an emoji, or "spin" for a circle that turns. */
  icon: Mark;
  /** A heading between the points. */
  head: string;
  /** The number of a point, and its first words in bold. */
  n: string;
  strong: string;
  selected: boolean;
  /** An open point shows its details. */
  open: boolean;
  details: string[];
  /** More about it, as Markdown. Only seen when somebody opens its number. */
  about: string;
  /** When it last changed, and each of its details: ISO times, or empty. Beside the details, so that an
   *  older page still understands them. */
  since: string;
  detailsSince: string[];
  /** When there isn't enough room for a compact list, the details with 1 go first, then 2, and so on. */
  detailsGo: number[];
  /** Where the text leads, and a word on how it is, which is never cut off. */
  href: string;
  note: string;
  /** The same for each detail, and how far in it stands: what stands on what. */
  detailsMore: More[];
  /** Always seen, indented below the text. */
  subs: Sub[];
};
export type Picture = { file: string; text: string };
export type Row = {
  text: string;
  since: string;
  mark: "question" | "left" | "changing" | "done";
  selected: boolean;
};
/** Something to be done: by the person who looks at it ("you"), or by the agent. */
export type Step = {
  who: "you" | "agent";
  text: string;
  state: "open" | "doing" | "done";
  /** Who or what waits for it. */
  waiting: string;
};
export type Review = {
  title: string;
  sub: string;
  /** "split": a list as a wheel on the left, the text on the right. "progress": a compact list for a
   *  screen that nobody scrolls; the details of an entry are short lines below it. */
  kind: "split" | "columns" | "stars" | "progress" | "one";
  columns: {
    title: string;
    entries: Entry[];
    /** Markdown, below the entries. */
    text: string;
  }[];
  /** A checklist below the last column. The next one stands out by itself. */
  steps: Step[];
  pictures: { title: string; ask: string; crop: boolean; items: Picture[] } | null;
  menu: { title: string; sort: string; hint: string; rows: Row[] } | null;
  /** Seconds until it moves on by itself. */
  countdown: number | null;
  left: string;
  next: string;
  who: string;
  state: "idle" | "working" | "talking" | "compacting";
  /** A small ball for each sub-agent. The id only tells them apart and is never shown. */
  helpers: Helper[];
};

class Wrong extends Error {}
type Raw = Record<string, unknown>;

const record = (value: unknown, name: string): Raw => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Wrong(name);
  return value as Raw;
};
/** Missing counts as empty; anything but text or a number doesn't fit. */
const text = (value: unknown, name: string, most = 2000): string => {
  if (value === undefined || value === null) return "";
  const said = typeof value === "number" ? String(value) : value;
  if (typeof said !== "string" || said.length > most) throw new Wrong(name);
  return said;
};
const list = (value: unknown, name: string, most: number): unknown[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > most) throw new Wrong(name);
  return value;
};
const oneOf = <T extends string>(value: unknown, all: readonly T[], name: string): T => {
  if (!all.includes(value as T)) throw new Wrong(name);
  return value as T;
};

const FILE = /^[0-9a-f]{64}$/;
const MOST_MARKDOWN = 20_000;
const MARKS = { q: "question", l: "left", w: "changing", d: "done" } as const;

function entry(value: unknown): Entry {
  const raw = record(value, "an entry");
  const details = list(raw.details ?? raw.sub, "details", 500);
  const times = Array.isArray(raw.detailsSince) ? raw.detailsSince : [];
  const steps = Array.isArray(raw.detailsGo) ? raw.detailsGo : [];
  const more = Array.isArray(raw.detailsMore) ? raw.detailsMore : [];
  return {
    id: text(raw.id, "id", 40),
    text: text(raw.text, "text"),
    icon: text(raw.icon, "icon", 40) || text(raw.emoji, "emoji", 40),
    head: text(raw.head, "head", 300),
    n: text(raw.n, "n", 40),
    strong: text(raw.strong, "strong"),
    selected: raw.selected === true || raw.sel === true,
    open: raw.open === true,
    details: details.map((one) => text(isDetail(one) ? one.text : one, "a detail")),
    since: time(raw.since),
    detailsSince: details.map((one, i) => time(isDetail(one) ? one.since : times[i])),
    detailsGo: details.map((one, i) => placeInOrder(isDetail(one) ? one.goes : steps[i])),
    ...{ href: address(raw.href), note: text(raw.note, "a note", 100) },
    detailsMore: details.map((one, i) => moreOf(isDetail(one) ? one : more[i])),
    subs: list(raw.subs, "subs", 50).map(sub),
    about: text(raw.about, "about", MOST_MARKDOWN),
  };
}

const placeInOrder = (value: unknown) =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 10_000
    ? (value as number)
    : 0;

/** Only the web: a link with anything else in it isn't one. */
const address = (value: unknown) =>
  typeof value === "string" && /^https:\/\/[^\s"'<>]{1,500}$/.test(value) ? value : "";

function moreOf(value: unknown): More {
  const { href, note, level } = isDetail(value) ? value : {};
  return {
    ...{ href: address(href), note: text(note, "a detail's note", 100) },
    level: Number.isInteger(level) ? Math.min(8, Math.max(0, level as number)) : 0,
  };
}

const isDetail = (value: unknown): value is Raw => value !== null && typeof value === "object";

/** Without a zone it would mean another time on each device. A list is still worth showing without it. */
function time(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:?\d\d)$/.test(value)) return "";
  const at = Date.parse(value);
  return Number.isNaN(at) ? "" : new Date(at).toISOString();
}

function sub(value: unknown): Sub {
  const raw = record(value, "a sub-entry");
  return { mark: text(raw.mark, "its mark", 40), text: text(raw.text, "its text") };
}

function helper(value: unknown): Helper {
  const raw = record(value, "a helper");
  return {
    id: text(raw.id, "a helper's id", 100),
    state: oneOf(raw.state ?? "working", ["working", "idle"] as const, "a helper's state"),
  };
}

function step(value: unknown): Step {
  const raw = record(value, "a step");
  return {
    who: oneOf(raw.who, ["you", "agent"] as const, "whose step it is"),
    text: text(raw.text, "a step's text", 500),
    state: oneOf(raw.state ?? "open", ["open", "doing", "done"] as const, "a step's state"),
    waiting: text(raw.waiting, "who waits for a step", 200),
  };
}

function row(value: unknown): Row {
  const raw = record(value, "a row");
  const mark = raw.mark ?? MARKS[raw.k as keyof typeof MARKS];
  return {
    text: text(raw.text, "a row's text", 500),
    since: text(raw.since, "since", 60),
    mark: oneOf(mark, Object.values(MARKS), "a row's mark"),
    selected: raw.selected === true || raw.sel === true,
  };
}

function picture(value: unknown): Picture {
  const raw = record(value, "a picture");
  const file = text(raw.file, "a picture's file", 64);
  // Empty: it couldn't be had, and only its text is shown.
  if (file && !FILE.test(file)) throw new Wrong("a picture's file");
  return { file, text: text(raw.text, "a picture's text", 500) };
}

/** Takes some short names, too: `cols`, `h`, `items`, `n`, `sub` and others. */
export function toReview(value: unknown): Review {
  const raw = record(value, "the whole");
  const pictures = raw.pictures ?? raw.pics;
  const shown = pictures ? record(pictures, "pictures") : null;
  const menu = raw.menu ? record(raw.menu, "menu") : null;
  const countdown = raw.countdown ?? raw.go ?? null;
  if (countdown !== null && !(Number.isInteger(countdown) && +countdown! >= 0 && +countdown! <= 60))
    throw new Wrong("countdown");
  return {
    title: text(raw.title, "title", 300),
    sub: text(raw.sub, "sub", 300),
    kind: oneOf(
      raw.kind ?? "columns",
      ["split", "columns", "stars", "progress", "one"] as const,
      "kind",
    ),
    columns: list(raw.columns ?? raw.cols, "columns", 12).map((one) => {
      const column = record(one, "a column");
      return {
        title: text(column.title ?? column.h, "a column's title", 300),
        entries: list(column.entries ?? column.items, "entries", 200).map(entry),
        text: text(column.text, "a column's text", MOST_MARKDOWN),
      };
    }),
    steps: list(raw.steps, "steps", 50).map(step),
    pictures: shown && {
      title: text(shown.title, "the pictures' title", 300),
      ask: text(shown.ask, "ask", 500),
      crop: shown.crop === true,
      items: list(shown.items, "the pictures", 12).map(picture),
    },
    menu: menu && {
      title: text(menu.title, "the menu's title", 300),
      sort: text(menu.sort, "sort", 100),
      hint: text(menu.hint, "hint", 300),
      rows: list(menu.rows ?? menu.items, "rows", 200).map(row),
    },
    countdown: countdown as number | null,
    left: text(raw.left, "left", 300),
    next: text(raw.next, "next", 300),
    who: text(raw.who, "who", 60),
    state: oneOf(
      raw.state ?? "idle",
      ["idle", "working", "talking", "compacting"] as const,
      "state",
    ),
    helpers: list(raw.helpers, "helpers", 60).map(helper),
  };
}

const NOTHING = "You're connected. Nothing is being shown right now.";

/** Nobody who is connected looks at an empty page. The name, the state and what is open stay. */
export function neverEmpty(review: Review): Review {
  const { title, sub, columns, steps, pictures, menu } = review;
  const filled = columns.some((one) => one.title || one.text || one.entries.length > 0);
  const something = title || sub || filled || steps.length > 0 || pictures || menu;
  return something ? review : { ...review, title: NOTHING };
}

export const MAX_PICTURE = 3 * 1024 * 1024;

/** By its first bytes, not by what it says about itself. Nothing that could hold a script. */
export function pictureType(bytes: Uint8Array): string | undefined {
  const starts = (at: number, ...these: number[]) => these.every((one, i) => bytes[at + i] === one);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return undefined;
}
