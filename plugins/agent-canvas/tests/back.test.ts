// "Come back to" runs by itself: with a clock of its own and made-up topics.
import { afterEach, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Back, fitting, newLines, topicsOf } from "../live/back.ts";
import { start } from "../live/live.ts";
import { toReview } from "../live/review.ts";
import { RunningFile } from "../src/running.ts";
import { startBroker } from "../agent-comms/link/test/broker";

type Given = Record<string, unknown> & { id: string; state: string };
const DAY = "2026-05-04T";
const garden = (): Given[] => [
  { id: "pond", title: "How deep?", kind: "question", since: `${DAY}14:30:00`, state: "open" },
  { id: "fence", title: "Which colour?", kind: "look", since: `${DAY}14:10:00`, state: "open" },
  { id: "beds", title: "The beds", kind: "question", since: `${DAY}15:00:00`, state: "open" },
  { id: "shed", title: "The shed", kind: "look", since: `${DAY}13:00:00`, state: "waiting" },
];

/** One screen with a clock that only the test moves. */
function screen(given = garden()) {
  let now = Date.parse(`${DAY}16:00:00`);
  const back = new Back(() => now);
  const look = () => {
    back.update(topicsOf(given)!);
    const review = toReview(back.into({ title: "The garden", cols: [], who: "example" }));
    const { menu, countdown } = review;
    return {
      ...{ review, menu, countdown, title: review.title, left: review.left },
      rows: menu?.rows.map((one) => one.text),
      at: menu?.rows.find((one) => one.selected)?.text,
    };
  };
  const pass = (seconds: number) => {
    let last = look();
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      last = look();
    }
    return last;
  };
  const set = (id: string, state: string) => {
    given.find((one) => one.id === id)!.state = state;
    return look();
  };
  look();
  return { back, look, pass, set, given };
}

test("opens with the oldest first and counts down to the first open one by itself", () => {
  const { back, look, pass } = screen();
  expect(look()).toMatchObject({ menu: null, countdown: null, left: "Which colour? · +2 more" });
  back.command("open");
  const opened = look();
  expect(opened.rows).toEqual(["The shed", "Which colour?", "How deep?", "The beds"]);
  // The one that waits for somebody else is in the list, but isn't next.
  expect(opened).toMatchObject({ at: "Which colour?", countdown: 10, left: "" });
  expect(opened.menu).toMatchObject({ sort: "Sorted by oldest first" });
  expect(opened.menu!.rows[0]).toMatchObject({ since: "1:00 PM", mark: "left" });
  expect(pass(1).countdown).toBe(9);
  expect(pass(8).countdown).toBe(1);
  expect(pass(1)).toMatchObject({
    title: "Which colour?",
    menu: null,
    left: "How deep? · +1 more",
  });
});

test("after done: check mark, list, countdown, the next one, until nothing is open", () => {
  const { back, pass, set } = screen();
  back.command("open");
  pass(10);
  const done = set("fence", "done");
  expect(done).toMatchObject({ at: "Which colour?", countdown: null });
  expect(done.menu!.rows[1]!.mark).toBe("done");
  expect(pass(3)).toMatchObject({ at: "How deep?", countdown: 10 });
  expect(pass(10)).toMatchObject({ title: "How deep?", menu: null });
  expect(set("pond", "changing")).toMatchObject({ at: "How deep?", countdown: null });
  const next = pass(3);
  // What was done before the last topic is no longer in the list.
  expect(next.rows).toEqual(["The shed", "How deep?", "The beds"]);
  expect(next).toMatchObject({ at: "The beds", countdown: 10 });
  expect(pass(10).title).toBe("The beds");
  set("beds", "done");
  const over = pass(3);
  expect(over).toMatchObject({ at: undefined, countdown: null });
  expect(over.menu!.hint).toBe("Nothing is open for you right now.");
  expect(pass(60).menu).not.toBeNull();
  // Once something is open again, it goes on.
  expect(set("pond", "open")).toMatchObject({ at: "How deep?", countdown: 10 });
});

test("while a topic is open, nothing else moves it", () => {
  const { back, look, pass, set, given } = screen();
  back.command("show pond");
  expect(look()).toMatchObject({ title: "How deep?", menu: null, countdown: null });
  given.push({ id: "new", title: "New", since: `${DAY}12:00:00`, state: "open" });
  set("fence", "done");
  set("beds", "changing");
  set("pond", "waiting");
  expect(pass(60)).toMatchObject({ title: "How deep?", menu: null });
  // Afterwards in the usual order.
  set("pond", "done");
  expect(pass(3)).toMatchObject({ at: "New", countdown: 10 });
});

test('"hang on" stops it, "go on" begins again, done goes on as well', () => {
  const { back, look, pass, set } = screen();
  back.command("open");
  pass(4);
  back.hear(["Something else", "Oh, hang on a second"]);
  expect(look()).toMatchObject({ at: "Which colour?", countdown: null });
  expect(pass(60).countdown).toBeNull();
  back.hear(["please don't go on"]);
  expect(look().countdown).toBeNull();
  back.hear(["okay, go on"]);
  expect(look().countdown).toBe(10);
  back.hear(["Wait"]);
  set("fence", "done");
  expect(pass(3)).toMatchObject({ at: "How deep?", countdown: 10 });
  back.command("hold");
  expect(look().countdown).toBeNull();
  back.command("go");
  expect(look().countdown).toBe(10);
});

test("what is said while a topic is open doesn't count for the list", () => {
  const { back, look } = screen();
  back.command("show pond");
  back.hear(["hang on", "sort by newest first"]);
  back.command("open");
  expect(look()).toMatchObject({ countdown: 10, at: "Which colour?" });
});

test("the order can be said or told; the countdown begins again", () => {
  const { back, look, pass } = screen();
  back.command("open");
  pass(5);
  back.hear(["Can you sort by newest first?"]);
  expect(look()).toMatchObject({ at: "The beds", countdown: 10 });
  expect(look().menu).toMatchObject({
    sort: "Sorted by newest first",
    hint: "Say “sort by oldest first” or “sort by kind”",
  });
  back.command("order kind");
  expect(look().rows).toEqual(["The shed", "Which colour?", "How deep?", "The beds"]);
});

test("the countdown can be turned off for good", () => {
  const { back, look, pass, set } = screen();
  back.command("open");
  back.hear(["don’t move on by yourself"]);
  expect(pass(30)).toMatchObject({ at: "Which colour?", countdown: null });
  set("fence", "done");
  expect(pass(30)).toMatchObject({ at: "How deep?", countdown: null });
  expect(look().menu!.hint).toEndWith("or “go on” to move on");
  back.hear(["go on"]);
  expect(look().countdown).toBe(10);
  back.command("countdown off");
  back.command("countdown on");
  expect(look().countdown).toBe(10);
});

test("beside a topic: done, approved, changed, the topic itself, open; oldest first in each", () => {
  const one = (id: string, state: string, hour: number): Given => ({
    ...{ id, title: id, kind: "question", state },
    since: `${DAY}${String(hour).padStart(2, "0")}:00:00`,
  });
  // Mixed up on purpose; the finished ones are the newest.
  const given = [
    ...[one("open 2", "open", 4), one("open 1", "open", 1), one("open 3", "open", 5)],
    ...[one("changed 2", "changed", 6), one("changed 1", "changed", 2), one("wait", "waiting", 3)],
    ...[one("approved 2", "approved", 9), one("approved 1", "approved", 8)],
    ...[one("done 4", "done", 14), one("done 1", "done", 11), one("done 3", "done", 13)],
    ...[one("done 2", "done", 12), one("being changed", "changing", 7)],
  ];
  const { back, look, pass, set } = screen(given);
  const beside = () =>
    look().review.columns[0]!.entries.map(
      (entry) => `${entry.icon} ${entry.text}${entry.selected ? " <" : ""}`,
    );
  // The order of the big list doesn't matter here.
  back.command("order newest");
  back.command("open");
  pass(10);
  expect(look().title).toBe("changed 2"); // "changed" waits for the user like "open".
  const above = ["✅ done 2", "✅ done 3", "✅ done 4", "👍 approved 1", "👍 approved 2"];
  const below = ["❓ open 1", "❓ open 2", "❓ open 3"];
  expect(beside()).toEqual([
    ...above,
    "spin being changed",
    "👀 changed 1",
    "👀 changed 2 <",
    ...below,
  ]);
  // Approved: the user is finished with it, so it goes on.
  expect(set("changed 2", "approved").at).toBe("changed 2");
  expect(look().menu!.rows.find((row) => row.selected)!.mark).toBe("done");
  pass(13);
  expect(look().title).toBe("open 3");
  expect(beside()).toEqual([
    ...[
      above[0]!,
      above[1]!,
      above[2]!,
      "👍 changed 2",
      above[3]!,
      above[4]!,
      "spin being changed",
      "👀 changed 1",
    ],
    ...["❓ open 3 <", "❓ open 1", "❓ open 2"],
  ]);
  // Merged while something else is on the screen: nothing moves, and it's one of the last three.
  expect(set("changed 2", "done").title).toBe("open 3");
  expect(beside().slice(0, 3)).toEqual(["✅ changed 2", "✅ done 3", "✅ done 4"]);
  // One that's looked at again after it was approved stays, too, when it's merged.
  given.push({ ...one("again", "approved", 10) });
  look();
  back.command("show again");
  expect(set("again", "done").title).toBe("again");
  set("again", "approved");
  expect(set("again", "changing")).toMatchObject({ at: "again", left: "" });
});

test("the big list: what is changed counts like open, what is approved isn't in it", () => {
  const { back, look, set } = screen();
  set("fence", "changed");
  set("pond", "approved");
  back.command("open");
  expect(look()).toMatchObject({ at: "Which colour?", countdown: 10 });
  expect(look().rows).toEqual(["The shed", "Which colour?", "The beds"]);
  expect(look().menu!.rows[1]!.mark).toBe("question");
});

test("a topic shows question, text, steps and pictures", () => {
  const { back, look, given } = screen();
  Object.assign(given[0]!, {
    question: "How deep should it be?",
    text: "## Why\nFrost goes down **far**.\n- One metre\n2. Two metres",
    steps: [{ who: "you", text: "Measure it", waiting: "the digger" }],
  });
  back.command("show pond");
  const { columns, steps, pictures } = look().review;
  expect(columns[1]!.entries.map((one) => one.strong)).toEqual(["How deep should it be?"]);
  // As it was written: the page makes headings, lists and code of it.
  expect(columns[1]!.text).toBe(given[0]!.text as string);
  expect(columns[0]!.entries.find((one) => one.selected)!.text).toBe("How deep?");
  expect(steps).toEqual([{ who: "you", text: "Measure it", state: "open", waiting: "the digger" }]);
  expect(pictures).toBeNull();
  Object.assign(given[0]!, { pictures: [{ src: "x", text: "One" }] });
  expect(look().review.pictures).toMatchObject({ ask: "How deep should it be?" });
});

test("a topic that disappears counts as finished", () => {
  const { back, pass, given } = screen();
  back.command("show pond");
  given.shift();
  expect(pass(3)).toMatchObject({ at: "Which colour?", countdown: 10 });
});

test("commands that aren't right do nothing", () => {
  const { back, look } = screen();
  for (const one of [
    "",
    "x",
    "show",
    "show nothing",
    "order",
    "order x",
    "open now",
    "go",
    "show a b",
  ])
    expect(back.command(one)).toMatch(/no such|isn't open/);
  expect(look().menu).toBeNull();
});

test("topics that don't fit are refused; none at all is all right", () => {
  expect(topicsOf(undefined)).toBeUndefined();
  const [one] = garden();
  const others = [{ state: "x" }, { since: "soon" }, { id: "" }, { title: "" }, { text: 3 }];
  for (const wrong of others) expect(() => topicsOf([{ ...one, ...wrong }])).toThrow("topic's");
  expect(() => topicsOf([one, one])).toThrow("same id");
  // Said at once, not only when it's opened.
  const later = [
    { steps: [{ who: "x" }] },
    { text: "x".repeat(20_001) },
    { pictures: [{ text: 3 }, { text: {} }] },
  ];
  for (const wrong of later)
    expect(() => topicsOf([one, { ...one, id: "b", ...wrong }])).toThrow("topic 2 of 2: ");
});

test("only what is new in the last lines counts, however many are given", () => {
  expect(newLines(["a", "b"], ["a", "b", "c"])).toEqual(["c"]);
  expect(newLines(["a", "b", "c"], ["b", "c", "d"])).toEqual(["d"]);
  expect(newLines(["a", "b"], ["a", "b"])).toEqual([]);
  expect(newLines(["a", "b"], [])).toEqual([]);
  expect(newLines([], ["a"])).toEqual(["a"]);
  expect(newLines(["wait", "wait"], ["wait", "wait", "wait"])).toEqual(["wait"]);
});

test("a sentence that is corrected later doesn't make the old ones count again", () => {
  const before = ["go on", "a", "b", "hang"];
  expect(newLines(before, ["go on", "a", "B!", "hang"])).toEqual([]);
  expect(newLines(before, ["go on", "a", "b", "hang on"])).toEqual(["hang on"]);
  expect(newLines(before, ["a", "b", "hang on", "c"])).toEqual(["hang on", "c"]);
  expect(newLines(before, ["A", "b", "hang", "c"])).toEqual(["c"]);
  // Everything is different: only the last one can be new for certain.
  expect(newLines(before, ["go on now", "x", "y"])).toEqual(["y"]);
  expect(newLines(["hang"], ["hang on"])).toEqual(["hang on"]);
});

test('"hang on" stays while nobody has finished anything', () => {
  const { back, look, pass, set } = screen();
  back.command("open");
  back.hear(["hang on"]);
  set("fence", "waiting");
  expect(pass(60)).toMatchObject({ at: "How deep?", countdown: null });
  for (const id of ["pond", "beds"]) set(id, "waiting");
  expect(pass(5).at).toBeUndefined();
  set("beds", "open");
  expect(pass(60)).toMatchObject({ at: "The beds", countdown: null });
  back.hear(["go on"]);
  expect(look().countdown).toBe(10);
});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of cleanup.splice(0).toReversed()) await one();
});

test("the running program takes the commands and hears the words", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-back-"));
  cleanup.push(() => rm(folder, { recursive: true }));
  const [data, words, heard, times] = ["data.json", "words.txt", "heard.sh", "times"].map((one) =>
    join(folder, one),
  );
  await writeFile(data!, JSON.stringify({ title: "The garden", topics: garden() }));
  await writeFile(words!, "hang on\n");
  await writeFile(heard!, `#!/bin/sh\necho >>'${times}'\ncat '${words}'\n`);
  await chmod(heard!, 0o700);
  await writeFile(times!, "");
  /** Until the words have been read from beginning to end once more, however busy the Mac is. */
  const heardAgain = async () => {
    const count = async () => (await Bun.file(times!).text()).length;
    for (const end = (await count()) + 3; (await count()) < end;) await Bun.sleep(20);
  };
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const ending = new AbortController();
  const said: string[] = [];
  const counted: string[] = [];
  const hear = spyOn(Back.prototype, "hear").mockImplementation(
    (lines) => void counted.push(...lines),
  );
  cleanup.push(() => hear.mockRestore());
  const running = start(
    {
      ...{ page: "http://127.0.0.1/", command: ["/bin/cat", data!], heard: heard!, everyMs: 50 },
      ...{ folder, ways: { brokers: [broker.url], stun: [] } },
    },
    (text) => void said.push(text),
    ending.signal,
  );
  // Also when something here fails: left running, it would show and start things in the other tests.
  cleanup.push(async () => (ending.abort(), await running));
  while (!said.some((one) => one.startsWith("showing"))) await Bun.sleep(20);
  await heardAgain();
  const file = new RunningFile(folder);
  expect(await file.tell("open")).toBe("The list is open.");
  expect(await file.tell("show nothing")).toBe("There is no such topic or page.");
  // "Hang on" from before the start doesn't count, a new one does, also after nothing for a moment.
  for (const text of ["", "hang on\n", "hang on\nHang on!\n"]) {
    expect(counted).toEqual([]);
    await writeFile(words!, text);
    await heardAgain();
  }
  expect(counted).toEqual(["Hang on!"]);
  // Without the right key nobody moves anything.
  const { port } = (await Bun.file(join(folder, "running.json")).json()) as { port: number };
  for (const headers of [{}, { "x-agent-canvas": "x" }] as Record<string, string>[]) {
    const options = { method: "POST", body: "close", headers };
    expect((await fetch(`http://127.0.0.1:${port}/tell`, options)).status).toBe(404);
  }
  await rm(words!);
  await heardAgain();
  expect(said.filter((one) => one.startsWith("problem"))).toHaveLength(1);
  expect(said.join()).not.toContain("garden");
}, 30_000);

test("one wrong topic of the command holds up no other", () => {
  const [good, twice, again] = garden();
  const { fit, wrong } = fitting(
    [
      ...[good, twice, { ...again, since: "" }, { ...again, title: "x".repeat(301) }, null],
      ...[{ ...again, id: good!.id }, again],
    ],
    [twice!.id],
  );
  expect(fit).toEqual([good, again]);
  expect(wrong.map((one) => one.split(" ")[1])).toEqual(["2", "3", "4", "5", "6"]);
  expect(wrong[0]).toBe("topic 2 of the command: its id is there already");
  expect(wrong.join()).not.toContain("xxx");
});

test("the list is also a page, with the same entries in the same order as the big one", () => {
  const { back, look, set } = screen();
  back.command("open");
  const same = () => {
    const page = toReview(back.page);
    expect(page.columns[0]!.entries.map((one) => one.text)).toEqual(look().rows!);
    return page;
  };
  const page = same();
  expect([page.title, page.sub, page.countdown]).toEqual(["Come back to", "3 open for you", null]);
  expect(page.columns[0]!.entries.map((one) => one.icon)).toEqual(["⬅️", "❓", "❓", "❓"]);
  expect(page.columns[0]!.entries[1]!.since).toBe(new Date(`${DAY}14:10:00`).toISOString());
  back.command("order newest");
  same();
  back.command("close");
  for (const id of ["pond", "fence", "beds"]) set(id, "done");
  expect(back.page).toMatchObject({ sub: "Nothing is open for you right now" });
  expect(new Back().page).toBeUndefined();
});

test("a page is asked for by name, and so is the way back; what moves by itself asks for nothing", () => {
  let now = 1000;
  const back = new Back(() => now, ["stacks"]);
  const given = garden();
  back.update(topicsOf(given)!);
  expect(back.call).toBeUndefined();
  expect(back.command("show stacks")).toBe("The page is shown.");
  expect(back.call).toEqual({ id: 1000, name: "stacks" });
  // In the same moment it's still a new one.
  back.command("close");
  expect(back.call).toEqual({ id: 1001, name: "" });
  now = 5000;
  back.command("show stacks");
  back.command("show pond");
  expect(back.call).toEqual({ id: 5001, name: "" });
  back.command("show stacks");
  back.command("open");
  back.command("show stacks");
  const last = back.call;
  back.command("hold");
  back.command("order newest");
  given[0]!.state = "done";
  back.update(topicsOf(given)!);
  expect(back.command("show lake")).toBe("There is no such topic or page.");
  expect(back.call).toBe(last);
});
