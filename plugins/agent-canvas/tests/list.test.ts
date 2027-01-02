// The list for the canvas out of made-up tasks.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toReview } from "../live/review.ts";
import { type Milestone, type Task, listFrom, progressOf } from "../src/list.ts";

const NOON = "2026-05-04T12:00:00.000Z";
const LATER = "2026-05-04T13:00:00.000Z";
const MILESTONES: Milestone[] = [
  { number: 1, name: "The pond, with fish" },
  { number: 2, name: "The shed" },
  { number: 3, name: "The fence" },
  { number: 4, name: "The gate", done: true },
];
const task = (id: number, status: string, milestone: unknown, more: Partial<Task> = {}): Task => ({
  id: String(id),
  subject: `#${id}: Work ${id}`,
  status,
  since: NOON,
  ...more,
  metadata: { milestone, ...more.metadata },
});
/** A sign in place of the words that most lines begin with, so that the lists below stay readable. */
const short = (text: string) => text.replace(/^working on:/, "🔨").replace(/^🔜 next:/, "🔜");
const from = (...tasks: Task[]) => {
  const { list, left } = listFrom(tasks, MILESTONES, "Our garden");
  const [doing, next] = list.cols.map(({ items }) => items);
  const lines = (doing ?? []).map(({ sub }) => (sub ?? []).map(({ text }) => short(text)));
  return { list, left, doing: doing!.map(({ id }) => id), next: next!.map(({ id }) => id), lines };
};

test("a milestone is in progress exactly when one of its tasks is", () => {
  const one = task(7, "pending", "The shed");
  expect(from(one)).toMatchObject({ doing: [], next: ["1", "2", "3"] });
  const busy = from({ ...one, status: "in_progress", since: LATER });
  expect(busy).toMatchObject({ doing: ["2"], next: ["1", "3"], lines: [["🔨 Work 7"]] });
  expect(busy.list.cols[0]!.items[0]).toMatchObject({ icon: "spin", since: LATER });
  expect(busy.list.cols[1]!.items.every(({ icon, sub }) => icon === "🔜" && !sub)).toBe(true);
  expect(from({ ...one, status: "completed" }).next).toEqual(["1", "3"]);
});

test("a task names its milestone by name or number, and an unknown one is said", () => {
  const { doing, left } = from(
    task(1, "in_progress", "the pond with fish"),
    task(2, "in_progress", 2),
    task(3, "in_progress", "3"),
    task(5, "in_progress", "The moon"),
    task(6, "pending", "The moon"),
    task(8, "in_progress", undefined),
  );
  expect({ doing, left }).toEqual({
    doing: ["1", "2", "3"],
    left: { without: ["8"], unknown: ["5"], done: [], untimed: ["1", "2", "3"] },
  });
});

test("the lines: now, waiting for the user, next, and all of them", () => {
  const now = (id: number, metadata = {}) => task(id, "in_progress", 1, { metadata });
  const later = (id: number, more: Partial<Task> = {}) => task(id, "pending", 1, more);
  expect(
    from(
      now(5, { blocked_on: "user" }),
      now(6, { stage: "review", line: "Fish" }),
      later(7, { metadata: { milestone_order: 2 } }),
      later(8, { metadata: { milestone_order: 1 }, blockedBy: ["5"] }),
      later(9),
    ).lines,
  ).toEqual([["👤 Work 5", "being reviewed: Fish", "🔜 Work 7"]]);
  expect(from(now(1), now(2), now(3), now(4), now(5), later(6)).lines).toEqual([
    ["🔨 Work 1", "🔨 Work 2", "🔨 Work 3", "🔨 Work 4", "🔨 Work 5", "🔜 Work 6"],
  ]);
});

test("every stage is said in words, and below it what is waited for, if that was said", () => {
  const now = (id: number, metadata: object, more: Partial<Task> = {}) =>
    task(id, "in_progress", 1, { metadata: { ...metadata }, ...more });
  const lines = (tasks: Task[], most?: number) =>
    listFrom(tasks, MILESTONES, "T", most).list.cols[0]!.items[0]!.sub!.map(({ text }) => text);
  const all = [
    now(1, { stage: "testing", waiting_for: "🚀 waiting for **the plumber**" }),
    now(2, { stage: "online", line: "The lamp", waiting_for: " " }),
    now(6, { stage: "merged", waiting_for: "your look" }),
    now(3, { waiting_for: "a word from someone@example.com" }),
    now(4, { blocked_on: "user", waiting_for: "you" }),
    task(5, "pending", 1, { metadata: { waiting_for: "rain" } }),
  ];
  const first = ["being tested: Work 1", "waiting for: the plumber"];
  expect(lines(all)).toEqual([
    ...[...first, "live: The lamp"],
    ...["merged: Work 6", "waiting for: your look"],
    ...["working on: Work 3", "waiting for: a word from (email address)"],
    ...["👤 Work 4", "🔜 next: Work 5"],
  ]);
  // It goes together with its task.
  expect(lines(all, 1)).toEqual([...first, "👤 Work 4", "and 3 more"]);
  const description = "1. 🔨 Dig\n2. 🌐 Water";
  expect(lines([now(1, { waiting_for: "a spade" }, { description })])).toEqual([
    ...["working on: Dig", "waiting for: a spade", "🔜 next: Water"],
  ]);
});

test("a single task shows its current step and the one after it", () => {
  const description =
    "Dig a hole. See 1. below\n\n1. Measure\n2. 🔨 Dig\n3. Fill in water\n4. Fish\n";
  const one = task(5, "in_progress", 1, { description });
  expect(from(one, task(6, "pending", 1)).lines).toEqual([["🔨 Dig", "🔜 Fill in water"]]);
  expect(from({ ...one, description: "1. Measure\n2. Dig" }).lines).toEqual([["🔨 Work 5"]]);
  expect(from({ ...one, description: "1. 🔨 Dig" }).lines).toEqual([["🔨 Dig"]]);
});

test("the most urgent first, then what changed last", () => {
  const now = (id: number, sign: string, since = NOON) =>
    task(id, "in_progress", 1, { subject: `#${id}: ${sign}Work ${id}`, since });
  const later = (id: number, sign: string) => ({ ...now(id, sign), status: "pending" });
  expect(from(now(1, ""), now(2, "1️⃣ "), now(3, "1️⃣ ", LATER), now(4, "0️⃣ ")).lines).toEqual([
    ["🔨 Work 4", "🔨 Work 3", "🔨 Work 2", "🔨 Work 1"],
  ]);
  expect(from(now(1, ""), later(2, "2️⃣ "), later(3, "1️⃣ ")).lines).toEqual([
    ["🔨 Work 1", "🔜 Work 3"],
  ]);
});

test("one of several tasks shows its step, too, unless it has a line of its own", () => {
  const description = "1. Measure\n2. 🔨 Dig\n3. Water";
  const one = task(5, "in_progress", 1, { description });
  const other = task(6, "in_progress", 1);
  expect(from(one, other).lines).toEqual([["🔨 Dig", "🔨 Work 6"]]);
  const own = { ...one, metadata: { milestone: 1, line: "The hole" } };
  expect(from(own, other).lines).toEqual([["🔨 The hole", "🔨 Work 6"]]);
  expect(from(own).lines).toEqual([["🔨 The hole"]]);
});

test("a list that is too long loses the least important lines first", () => {
  const now = (id: number, milestone: number, sign = "2️⃣ ", metadata = {}) =>
    task(id, "in_progress", milestone, { subject: `#${id}: ${sign}Work ${id}`, metadata });
  const tasks = [
    ...[now(1, 1, "0️⃣ "), now(2, 1, "0️⃣ "), now(3, 1, "0️⃣ "), now(4, 1)],
    ...[now(5, 2), now(6, 2), now(7, 2), now(8, 2)],
    ...[now(9, 3), now(10, 3, "2️⃣ ", { blocked_on: "user" }), task(11, "pending", 3)],
  ];
  const lines = (most: number) =>
    listFrom(tasks, MILESTONES, "T", most).list.cols[0]!.items.map(({ sub }) =>
      sub!.map(({ text }) => short(text).replace("Work ", "")).join(" "),
    );
  const [one, two] = ["🔨 1 🔨 2 🔨 3 🔨 4", "🔨 5 🔨 6 🔨 7 🔨 8"];
  expect(lines(14)).toEqual([one, two, "🔨 9 👤 10 🔜 11"]);
  expect(lines(13)).toEqual([one, two, "🔨 9 👤 10"]);
  // What isn't shown is always counted.
  expect(lines(12)).toEqual([one, "🔨 5 🔨 6 and 2 more", "🔨 9 👤 10"]);
  expect(lines(11)).toEqual([one, "🔨 5 and 3 more", "🔨 9 👤 10"]);
  // What is most urgent goes last.
  expect(lines(10)).toEqual(["🔨 1 🔨 2 and 2 more", "🔨 5 and 3 more", "🔨 9 👤 10"]);
  // More than that never goes: the first of each, and what waits for the user.
  expect(lines(9)).toEqual(["🔨 1 and 3 more", "🔨 5 and 3 more", "🔨 9 👤 10"]);
  expect(lines(1)).toEqual(lines(9));
});

test("what waits for the user is never hidden in a count", () => {
  const now = (id: number, metadata = {}) =>
    task(id, "in_progress", 1, { subject: `#${id}: 2️⃣ Work ${id}`, metadata });
  const user = { blocked_on: "user" };
  const lines = (tasks: Task[], most = 30) =>
    listFrom(tasks, MILESTONES, "T", most).list.cols[0]!.items[0]!.sub!.map(({ text }) =>
      short(text),
    );
  const four = [now(1), now(2), now(3), now(4, user)];
  expect(lines(four)).toEqual(["🔨 Work 1", "🔨 Work 2", "🔨 Work 3", "👤 Work 4"]);
  expect(lines(four, 1)).toEqual(["🔨 Work 1", "👤 Work 4", "and 2 more"]);
  const waiting = [now(1), now(2, user), now(3, user), now(4, user), now(5, user)];
  expect(lines(waiting, 1)).toEqual(["🔨 Work 1", ...[2, 3, 4, 5].map((id) => `👤 Work ${id}`)]);
});

test("the limit also holds when everything is most urgent", () => {
  const tasks = [1, 2, 3].flatMap((milestone) =>
    [1, 2, 3, 4].map((i) => {
      const id = milestone * 10 + i;
      return task(id, "in_progress", milestone, { subject: `#${id}: 0️⃣ Work ${id}` });
    }),
  );
  for (const most of [15, 14, 12, 9]) {
    const { items } = listFrom(tasks, MILESTONES, "T", most).list.cols[0]!;
    expect(items.reduce((sum, { sub }) => sum + 1 + sub!.length, 0)).toBeLessThanOrEqual(most);
  }
});

test("the age is that of the last progress that was said, not that of a tidied file", () => {
  const at = Date.parse("2026-05-04T12:00:00Z");
  const said = (progress_at: unknown) => progressOf({ metadata: { progress_at } }, at);
  expect(said("2026-05-04T07:30:00-04:00")).toBe("2026-05-04T11:30:00.000Z");
  expect(said("2026-05-04T11:30:00Z")).toBe("2026-05-04T11:30:00.000Z");
  for (const wrong of [
    "2026-05-04T11:30:00",
    "2026-05-04T13:00:00Z",
    "now",
    "",
    "Txx:99Z",
    5,
    null,
  ])
    expect(said(wrong)).toBe("");
  const metadata = { progress_at: "2026-05-04T11:30:00Z" };
  const { list, left } = from(
    task(1, "in_progress", 1, { metadata, since: progressOf({ metadata }, at) }),
    task(2, "in_progress", 1, { since: LATER }), // Its file was only tidied up.
  );
  expect(list.cols[0]!.items[0]!.since).toBe("2026-05-04T11:30:00.000Z");
  expect(left.untimed).toEqual(["2"]);
});

test("those that aren't shown say how long the oldest of them has stood still", () => {
  const minutes = [59, 57, 55, 16, 31];
  const tasks = minutes.map((at, i) =>
    task(i + 1, "in_progress", 1, { since: `2026-05-04T12:${at}:00.000Z` }),
  );
  const last = (most: number) =>
    listFrom(tasks, MILESTONES, "T", most).list.cols[0]!.items[0]!.sub!.at(-1);
  const since = "2026-05-04T12:16:00.000Z";
  expect(last(4)).toEqual({ text: "and 3 more", since });
  expect(last(1)).toEqual({ text: "and 4 more", since });
});

test("the page is told in which order lines go when it has too little room", () => {
  const now = (id: number, milestone: number, sign = "", metadata = {}) =>
    task(id, "in_progress", milestone, { subject: `#${id}: ${sign}Work ${id}`, metadata });
  const tasks = [
    ...[now(1, 1, "0️⃣ "), now(2, 1, "0️⃣ "), now(3, 1), task(4, "pending", 1)],
    ...[now(5, 2), now(6, 2), now(7, 2, "", { blocked_on: "user" }), task(8, "pending", 2)],
  ];
  const { list } = listFrom(tasks, MILESTONES, "T");
  const { entries } = toReview(list).columns[0]!;
  // The first one and what waits for the user stay; the next ones go first, and 0️⃣ last.
  expect(entries.map(({ detailsGo }) => detailsGo)).toEqual([
    [0, 5, 3, 2],
    [0, 4, 0, 1],
  ]);
  expect(toReview(JSON.parse(JSON.stringify(toReview(list))))).toEqual(toReview(list));
  // A list that is short already gives the page nothing to take away.
  const short = toReview(listFrom(tasks, MILESTONES, "T", 7).list).columns[0]!.entries;
  expect(short.flatMap(({ detailsGo }) => detailsGo).every((goes) => goes === 0)).toBe(true);
});

test("a milestone with very many tasks doesn't stop the whole list", () => {
  const tasks = Array.from({ length: 80 }, (_, i) => task(i + 1, "in_progress", 1));
  const { entries } = toReview(listFrom(tasks, MILESTONES, "T").list).columns[0]!;
  expect(entries[0]!.details).toHaveLength(80);
});

test("no line goes for a count that takes the same room", () => {
  const now = (id: number) => task(id, "in_progress", 1);
  const lines = (tasks: Task[], most: number) =>
    listFrom(tasks, MILESTONES, "T", most).list.cols[0]!.items[0]!.sub!.map(({ text }) =>
      short(text),
    );
  expect(lines([now(1), now(2)], 1)).toEqual(["🔨 Work 1", "🔨 Work 2"]);
  expect(lines([now(1), now(2), now(3)], 3)).toEqual(["🔨 Work 1", "and 2 more"]);
});

test("a milestone that is done isn't left out quietly while somebody works on it", () => {
  expect(from(task(5, "in_progress", "The gate"), task(6, "pending", "The gate"))).toMatchObject({
    left: { without: [], unknown: [], done: ["5"] },
    doing: [],
    next: ["1", "2", "3"],
  });
});

test("only words for the canvas: no links, addresses, signs or wishes, and nothing kept off it", () => {
  const { lines } = from(
    task(5, "in_progress", 1, {
      subject: "#5: 2️⃣ 👤 Ask someone@example.com about https://example.com/x (wish 12)",
    }),
    task(6, "in_progress", 1, { subject: "A secret", metadata: { canvas: false } }),
  );
  expect(lines).toEqual([["🔨 Ask (email address) about (link)"]]);
});

test("nothing about this Mac or the network at home gets through", () => {
  for (const [subject, seen] of [
    ["Try 192.168.7.20:8080/x and 192.168.7.20.", "Try (address) and (address)."],
    [
      "Try printer.local, my-tv.lan:80/a and localhost:3000",
      "Try (address), (address) and (address)",
    ],
    ["Try fe80::1c2:3 and 2001:db8:0:1:2:3:4:5", "Try (address) and (address)"],
    ["See /Users/someone/notes and ~/src/x.md", "See (path) and (path)"],
    ["See $HOME/x on box.fritz.box", "See (path) on (address)"],
    ["**Dig** with `a spade`", "Dig with a spade"],
    [
      "At 10:20:30, version 1.2.3, settings.local.json, and/or",
      "At 10:20:30, version 1.2.3, settings.local.json, and/or",
    ],
  ] as const) {
    expect(from(task(5, "in_progress", 1, { subject })).lines).toEqual([[`🔨 ${seen}`]]);
    const description = `1. 🔨 ${subject}`;
    expect(from(task(5, "in_progress", 1, { description })).lines).toEqual([[`🔨 ${seen}`]]);
  }
});

test("a very long text doesn't stop the list", () => {
  const { list, lines } = from(task(5, "in_progress", 1, { subject: "x".repeat(5000) }));
  expect(lines[0]![0]).toHaveLength("🔨 ".length + 200);
  expect(() => toReview(list)).not.toThrow();
});

test("a task that is kept off the canvas still counts for its milestone", () => {
  const secret = task(5, "in_progress", 1, { subject: "A secret", metadata: { canvas: false } });
  expect(from(secret, task(6, "completed", 1))).toMatchObject({ doing: ["1"], lines: [[]] });
  expect(from(secret, task(6, "pending", 1)).lines).toEqual([["🔜 Work 6"]]);
});

test("the command reads the files, and the canvas understands what it prints", async () => {
  const folder = await mkdtemp(join(tmpdir(), "canvas-list-"));
  const { since: _, ...stored } = task(5, "in_progress", "The shed");
  await Bun.write(join(folder, "tasks/5.json"), JSON.stringify(stored));
  await Bun.write(join(folder, "tasks/6.json"), '{"id": "6", "subj');
  await Bun.write(
    join(folder, "tasks/7.json"),
    JSON.stringify({ ...stored, id: "7", metadata: { milestone: "?" } }),
  );
  await Bun.write(join(folder, "all.yaml"), Bun.YAML.stringify({ milestones: MILESTONES }));
  const tool = join(import.meta.dir, "../bin/canvas-list");
  const run = (...args: string[]) => Bun.$`${process.execPath} ${tool} ${args}`.quiet().nothrow();
  const done = await run(
    "--tasks",
    join(folder, "tasks"),
    "--milestones",
    join(folder, "all.yaml"),
  );
  const review = toReview(done.json());
  expect(review.columns[0]!.entries[0]).toMatchObject({
    id: "2",
    details: ["working on: Work 5"],
  });
  expect(review.columns[0]!.entries[0]!.detailsSince[0]).not.toBe("");
  const check = await run(
    "--tasks",
    join(folder, "tasks"),
    "--milestones",
    join(folder, "all.yaml"),
    "--check",
  );
  expect(check.stdout.toString()).toBe(
    "In progress, but with a milestone that isn't in the file: #7\n" +
      "In progress, but without a right metadata.progress_at, so its age is that of its file: #5\n",
  );
  expect(check.exitCode).toBe(1);
  expect((await run()).exitCode).toBe(1);
  await rm(folder, { recursive: true });
});
