// "Come back to": the topics that wait for the user. It's told only what the topics are and what state each
// has. Order, countdown, opening the next one and ticking off come from here, so that nobody does it by hand.
// Nothing here knows the screen: it turns topics into the data of the ordinary view, once a second.

import type { Call } from "./pages.ts";
import { toReview } from "./review.ts";

export type Order = "oldest" | "newest" | "kind";
type State = "open" | "waiting" | "changing" | "changed" | "approved" | "done";
export type Topic = {
  id: string;
  title: string;
  kind: string;
  /** When it came up, in milliseconds. */
  since: number;
  state: State;
  question: string;
  text: string;
  crop: boolean;
  pictures: unknown[];
  steps: unknown[];
  /** Not its own text or pictures, but this view of the command. */
  view: string;
  /** When it was finished, in milliseconds, if that's known. */
  doneAt: number | undefined;
};
type Raw = Record<string, unknown>;

export const COUNT_S = 10;
/** The check mark is seen before the frame glides on. */
const DONE_MS = 3000;
/** Finished ones that the list beside a topic still shows. */
const LAST_DONE = 3;
const STATES: State[] = ["open", "waiting", "changing", "changed", "approved", "done"];
const ORDERS: Order[] = ["oldest", "newest", "kind"];
const MARKS = {
  ...{ open: "question", changed: "question", waiting: "left" },
  ...{ changing: "changing", approved: "done", done: "done" },
} as const;
/** The same list as a page of its own. */
export const COME_BACK = "come-back";
const SIGNS = {
  ...{ open: "❓", changed: "👀", waiting: "⬅️", changing: "🤖", approved: "👍", done: "✅" },
} as const;
/** The groups of the list beside a topic, from top to bottom. The topic itself comes before "open". */
const BESIDE = [
  { state: "done", icon: "✅" },
  { state: "approved", icon: "👍" },
  { state: "changing", icon: "spin" },
  { state: "changed", icon: "👀" },
  { state: "open", icon: "❓" },
] as const;
/** The user has the next move. */
const isOpen = (one?: Topic) => one?.state === "open" || one?.state === "changed";
/** The user has nothing more to do with it. */
const isOver = (state?: State) => state === "approved" || state === "done";
const byAge = (a: Topic, b: Topic) => a.since - b.since || (a.id < b.id ? -1 : 1);
const MOST = 200;

const wrong = (what: string) => new Error(`a topic's ${what} doesn't fit`);

function topic(value: unknown): Topic {
  const raw = (value ?? {}) as Raw;
  const text = (name: string) => {
    const said = raw[name] ?? "";
    if (typeof said !== "string") throw wrong(name);
    return said;
  };
  const list = (name: string) => {
    const said = raw[name] ?? [];
    if (!Array.isArray(said)) throw wrong(name);
    return said as unknown[];
  };
  const since = Date.parse(text("since"));
  if (Number.isNaN(since)) throw wrong("since");
  if (!text("id")) throw wrong("id");
  if (!text("title")) throw wrong("title");
  if (!STATES.includes(raw.state as State)) throw wrong("state");
  return {
    ...{ id: text("id"), title: text("title"), kind: text("kind"), since },
    ...{ state: raw.state as State, question: text("question"), text: text("text") },
    ...{ crop: raw.crop === true, pictures: list("pictures"), steps: list("steps") },
    ...{ view: text("view"), doneAt: Number.isFinite(raw.doneAt) ? Number(raw.doneAt) : undefined },
  };
}

/** What wouldn't fit once it's opened is said now, not when its turn comes. */
function whole(one: Topic): Topic {
  const { title, question, steps } = one;
  const items = one.pictures.map((picture) => {
    const { src, text } = (picture ?? {}) as Raw;
    if (typeof src !== "string" || !src) throw wrong("picture");
    return { text };
  });
  const pictures = items.length > 0 ? { ask: question, items } : null;
  toReview({ title, steps, pictures, columns: [columnOf(one)] });
  return one;
}

/** Undefined if the data have none, and then everything stays as it is without this part. */
export function topicsOf(value: unknown): Topic[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > MOST) throw new Error("the topics don't fit");
  const topics = value.map((one, i) => {
    try {
      return whole(topic(one));
    } catch (error) {
      throw new Error(`topic ${i + 1} of ${value.length}: ${(error as Error).message}`);
    }
  });
  if (new Set(topics.map((one) => one.id)).size < topics.length)
    throw new Error("two topics have the same id");
  return topics;
}

/** Those that can stand beside the ones with the ids in `taken`, and why the others can't. One that is
 *  wrong mustn't hold up the rest. */
export function fitting(given: unknown[], taken: string[]) {
  const [ids, fit, wrong] = [new Set(taken), [] as unknown[], [] as string[]];
  given.forEach((one, i) => {
    const out = (why: string) => void wrong.push(`topic ${i + 1} of the command: ${why}`);
    try {
      const { id } = whole(topic(one));
      if (ids.has(id)) return out("its id is there already");
      if (ids.size >= MOST) return out("there are too many");
      ids.add(id);
      fit.push(one);
    } catch (error) {
      out((error as Error).message);
    }
  });
  return { fit, wrong };
}

/** What is new in the last lines of something that goes on, however many of them are given. A sentence may
 *  be corrected later: only the last one counts again then, so that no old word stops or moves anything. */
export function newLines(before: string[], now: string[]): string[] {
  if (before.length === 0) return now;
  let best = { same: 0, known: now.length - 1 };
  for (let gone = 0; gone < before.length; gone++) {
    const stayed = before.slice(gone);
    const same = stayed.filter((line, i) => line === now[i]).length;
    if (same > best.same) best = { same, known: stayed.length };
  }
  const { same, known } = best;
  const corrected = same > 0 && known <= now.length && now[known - 1] !== before.at(-1);
  return now.slice(Math.max(0, corrected ? known - 1 : known));
}

function sinceText(since: number, now: number): string {
  const [then, today] = [new Date(since), new Date(now)];
  const time = then.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (then.toDateString() === today.toDateString()) return time;
  return `${then.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

/** The question, and below it the text as it was written. */
const columnOf = ({ question, text }: Topic): Raw => ({
  entries: question ? [{ strong: question }] : [],
  text,
});

type Phase =
  | { on: "nothing" }
  | { on: "topic"; id: string }
  /** `next`: where the frame is. `from`: when the countdown begins. `held`: "hang on" was said. */
  | { on: "list"; next: string | undefined; from: number; held: boolean };

export class Back {
  private phase: Phase = { on: "nothing" };
  private order: Order = "oldest";
  private moves = true;
  private topics: Topic[] = [];
  /** Done while the list was open or just before: they stay in it until the next topic opens. */
  private readonly ticked = new Set<string>();
  /** When it was seen to be done, for the last ones beside a topic. */
  private readonly doneAt = new Map<string, number>();
  /** What was asked for last by name: one of the program's pages, or "" for all else. */
  call: Call | undefined;
  /** The one that was just finished; the frame stays on it for a moment. */
  private finished: string | undefined;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly pages: string[] = [],
    private readonly isThere: (page: string) => boolean = () => true,
  ) {}

  /** `open`, `show <id>`, `order <…>`, `go`, `hold`, `countdown on|off`, `close`. Returns what to say. */
  command(text: string): string {
    const [what = "", more = "", ...rest] = text.trim().split(/\s+/);
    const none = "There is no such command for the list. Nothing was done.";
    if (rest.length > 0 || (more && !["show", "order", "countdown"].includes(what))) return none;
    if (what === "open") {
      this.ask("");
      this.list();
      return this.first() ? "The list is open." : "The list is open. No topic is open.";
    }
    if (what === "show") {
      if (!this.topics.some((one) => one.id === more)) {
        if (!this.pages.includes(more)) return "There is no such topic or page.";
        this.ask(more);
        if (!this.isThere(more))
          return "The page isn't there yet. It comes as soon as its command works.";
        return "The page is shown.";
      }
      this.ask("");
      this.show(more);
      return "The topic is shown.";
    }
    if (what === "order" && ORDERS.includes(more as Order)) {
      this.sort(more as Order);
      return "The order is changed.";
    }
    if (what === "countdown" && (more === "on" || more === "off")) {
      this.moves = more === "on";
      if (this.moves) this.go();
      return `The countdown is ${more}.`;
    }
    if (what === "go" || what === "hold") {
      if (this.phase.on !== "list") return "The list isn't open. Nothing was done.";
      if (what === "go") this.go();
      else this.phase.held = true;
      return what === "go" ? "It moves on." : "It waits.";
    }
    if (what === "close") {
      this.ask("");
      this.phase = { on: "nothing" };
      this.ticked.clear();
      return "Closed.";
    }
    return none;
  }

  /** By the time, so that it's a new one after a restart as well. */
  private ask(name: string): void {
    this.call = { id: Math.max(this.now(), (this.call?.id ?? 0) + 1), name };
  }

  /** What the user has said since the last time. Only the list listens. */
  hear(lines: string[]): void {
    for (const line of lines) {
      if (this.phase.on !== "list") return;
      const order = /\bsort(?:ed)? (?:it |them )?by (?:the )?(newest|oldest|kind)\b/i.exec(line);
      if (order) this.sort(order[1]!.toLowerCase() as Order);
      else if (/\bdo(?:n.?t| not) move on by yourself\b/i.test(line)) this.moves = false;
      else if (/\b(?:hang|hold) on\b|^\W*wait\b/i.test(line)) this.phase.held = true;
      else if (
        (this.phase.held || !this.moves) &&
        /\b(?:go|move) on\b/i.test(line) &&
        !/n.t |not /i.test(line)
      )
        this.go();
    }
  }

  /** The new state of all topics. */
  update(topics: Topic[]): void {
    const before = new Map(this.topics.map((one) => [one.id, one]));
    this.topics = topics;
    const { phase } = this;
    for (const { id, state } of topics) {
      const was = before.get(id)?.state;
      if (was && was !== "done" && state === "done") this.doneAt.set(id, this.now());
      if (phase.on !== "nothing" && was && !isOver(was) && isOver(state)) this.ticked.add(id);
    }
    if (phase.on === "nothing") return;
    if (phase.on === "topic") {
      // Whatever happens to the others, the one on the screen stays until it's finished itself.
      const state = topics.find((one) => one.id === phase.id)?.state;
      const was = before.get(phase.id)?.state;
      const goes = state === "changing" || (isOver(state) && !isOver(was));
      if (state && (state === was || !goes)) return;
      this.finished = state && phase.id;
      this.list(DONE_MS);
    } else if (phase.next === undefined || !isOpen(this.find(phase.next))) {
      // "Hang on" is over with a topic that's finished, not when it only waits for somebody else.
      const state = topics.find((one) => one.id === phase.next)?.state;
      const held = phase.held && (phase.next === undefined || state === "waiting");
      this.finished = phase.next;
      this.list(phase.next === undefined ? 0 : DONE_MS, held);
    }
  }

  /** The command's view that the topic on the screen wants, or nothing. */
  get wants(): string {
    return (this.phase.on === "topic" && this.find(this.phase.id)?.view) || "";
  }

  /** The list or a topic is on the screen, so that the ordinary view isn't needed. */
  get fills(): boolean {
    return this.phase.on === "list" || (this.phase.on === "topic" && !this.wants);
  }

  /** Puts itself into the data of the ordinary view. */
  into(raw: Raw): Raw {
    this.moveOn();
    const { phase } = this;
    const open = this.sorted().filter(isOpen);
    const current = phase.on === "topic" && this.topics.find((one) => one.id === phase.id);
    if (phase.on === "list") return { ...raw, left: "", ...this.menu() };
    const [first, ...others] = open.filter((one) => one !== current);
    const more = others.length > 0 ? ` · +${others.length} more` : "";
    // Both together must fit, however long the title is.
    const left = first ? first.title.slice(0, 280) + more : "";
    return current && !current.view ? { ...raw, left, ...this.view(current) } : { ...raw, left };
  }

  /** All that isn't over, as the big list has it, but it stands still and opens nothing. Without topics
   *  there is none. */
  get page(): Raw | undefined {
    if (this.topics.length === 0) return undefined;
    const all = this.sorted().filter((one) => !isOver(one.state));
    const open = all.filter(isOpen).length;
    const items = all.map((one) => ({
      ...{ icon: SIGNS[one.state], text: one.title, since: new Date(one.since).toISOString() },
    }));
    return {
      ...{ title: "Come back to", kind: "progress", cols: [{ h: "", items }] },
      sub: open > 0 ? `${open} open for you` : "Nothing is open for you right now",
    };
  }

  private view(current: Topic): Raw {
    const { title, question, crop, pictures, steps } = current;
    const entries = this.beside(current).map((one) => ({
      icon: BESIDE.find(({ state }) => state === one.state)?.icon ?? "❓",
      text: one.title,
      selected: one === current,
    }));
    return {
      ...{ title, sub: "", kind: "split", steps, menu: null, countdown: null, go: null },
      ...{ cols: undefined, pics: undefined },
      columns: [{ entries }, columnOf(current)],
      pictures: pictures.length > 0 ? { title, ask: question, crop, items: pictures } : null,
    };
  }

  /** What is finished moves up, what is to come waits below. In each group the oldest first, whatever the
   *  order of the big list is. */
  private beside(current: Topic): Topic[] {
    const others = this.topics.filter((one) => one !== current).toSorted(byAge);
    const doneAt = (one: Topic) => one.doneAt ?? this.doneAt.get(one.id) ?? one.since;
    const done = others.filter((one) => one.state === "done");
    const last = new Set(done.toSorted((a, b) => doneAt(b) - doneAt(a)).slice(0, LAST_DONE));
    return BESIDE.flatMap(({ state }) => {
      const group = others.filter((one) => one.state === state);
      if (state === "done") return group.filter((one) => last.has(one));
      return state === "open" ? [current, ...group] : group;
    });
  }

  private menu(): Raw {
    if (this.phase.on !== "list") return {};
    const { next, from, held } = this.phase;
    const now = this.now();
    const resting = now < from && this.finished !== undefined;
    const at = resting ? this.finished : next;
    const rows = this.sorted()
      .filter((one) => !isOver(one.state) || this.ticked.has(one.id))
      .map((one) => ({
        text: one.title,
        since: sinceText(one.since, now),
        mark: MARKS[one.state],
        selected: one.id === at,
      }));
    const names = { oldest: "oldest first", newest: "newest first", kind: "kind" };
    const [a, b] = ORDERS.filter((one) => one !== this.order).map(
      (one) => `“sort by ${names[one]}”`,
    );
    const sorts = `Say ${a} or ${b}`;
    const counts = next !== undefined && !resting && !held && this.moves;
    return {
      menu: {
        ...{ title: "Come back to", sort: `Sorted by ${names[this.order]}`, rows },
        hint:
          next === undefined
            ? "Nothing is open for you right now."
            : held
              ? "Waiting. Say “go on” to move on"
              : this.moves
                ? sorts
                : `${sorts}, or “go on” to move on`,
      },
      countdown: counts ? Math.max(1, COUNT_S - Math.floor((now - from) / 1000)) : null,
      go: null,
    };
  }

  private moveOn(): void {
    const { phase } = this;
    if (phase.on !== "list" || phase.next === undefined || phase.held || !this.moves) return;
    if (this.now() - phase.from >= COUNT_S * 1000) this.show(phase.next);
  }

  private show(id: string): void {
    this.phase = { on: "topic", id };
    this.ticked.clear();
    this.finished = undefined;
  }

  private list(restMs = 0, held = false): void {
    if (restMs === 0) this.finished = undefined;
    this.phase = { on: "list", next: this.first(), from: this.now() + restMs, held };
  }

  private go(): void {
    if (this.phase.on !== "list") return;
    this.moves = true;
    this.list();
  }

  /** Another order leads to another next topic, so the countdown begins again. */
  private sort(order: Order): void {
    this.order = order;
    if (this.phase.on !== "list") return;
    this.list(0, this.phase.held);
  }

  private find(id: string): Topic | undefined {
    return this.topics.find((one) => one.id === id);
  }

  private first(): string | undefined {
    return this.sorted().find(isOpen)?.id;
  }

  private sorted(): Topic[] {
    if (this.order === "newest") return this.topics.toSorted((a, b) => byAge(b, a));
    if (this.order === "oldest") return this.topics.toSorted(byAge);
    return this.topics.toSorted((a, b) => a.kind.localeCompare(b.kind) || byAge(a, b));
  }
}
