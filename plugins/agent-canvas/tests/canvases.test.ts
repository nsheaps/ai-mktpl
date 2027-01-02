// Several canvases: what is kept on the Mac, and who can go back to it. All with made-up content.
import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker } from "../agent-comms/link/test/broker";
import { Canvases, namedOf } from "../live/canvases.ts";
import { start } from "../live/live.ts";
import { toReview } from "../live/review.ts";
import type { Body } from "../live/signed.ts";
import { RunningFile } from "../src/running.ts";
import { visit } from "./visitor.ts";

const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const GARDEN = { id: "garden", name: "Garden plan" };
const POND = { id: "pond", name: "The pond" };
const FILE = "a".repeat(64);
const none = new Map<string, string>();

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});
async function place(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "agent-canvas-kept-"));
  cleanup.push(() => rm(made, { recursive: true }));
  return made;
}

/** With a clock that only the test moves. */
async function canvases(folder: string) {
  const time = { now: 1_800_000_000_000 };
  const said: string[] = [];
  const open = () =>
    Canvases.open(
      folder,
      "code",
      (text) => void said.push(text),
      () => time.now,
    );
  return { time, said, open, all: await open() };
}

test("a name and an id, or none; an id leads to no other file", () => {
  expect(namedOf(undefined)).toBeUndefined();
  expect(namedOf({ id: "a-1", name: " A " })).toEqual({ id: "a-1", name: "A" });
  for (const id of ["../x", "a/b", "", "A", "-a", ".a", "x".repeat(41), 3])
    expect(() => namedOf({ id, name: "A" })).toThrow("id");
  for (const name of ["", " ", 3, "x".repeat(81)])
    expect(() => namedOf({ id: "a", name })).toThrow("name");
});

test("another id keeps the one before, at rest, for this user only and through a restart", async () => {
  const folder = await place();
  const { time, open, all } = await canvases(folder);
  const review = toReview({
    ...{ title: "Beds", go: 7, left: "x", state: "working", helpers: [{ id: "1" }] },
    menu: { title: "M", items: [] },
    pictures: { title: "P", items: [{ file: FILE, text: "a" }] },
  });
  await all.set(
    GARDEN,
    review,
    new Map([
      [FILE, DOT],
      ["b".repeat(64), DOT],
    ]),
  );
  expect(all.names()).toEqual({ live: "garden", list: [GARDEN], more: 0 });
  time.now += 1000;
  await all.set(POND, toReview({ title: "Pond" }), none);
  const past = { ...GARDEN, changed: time.now - 1000 };
  expect(all.names()).toEqual({ live: "pond", list: [POND, past], more: 0 });

  const file = join(folder, "canvases", "garden.json");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await stat(join(folder, "canvases"))).mode & 0o777).toBe(0o700);
  await all.save();
  const again = await open();
  const kept = (await again.take("garden"))!;
  expect(kept.review).toMatchObject({ title: "Beds", menu: null, countdown: null, left: "" });
  expect(kept.review).toMatchObject({ state: "idle", helpers: [] });
  // Only the pictures that it shows.
  expect(kept.files).toEqual([[FILE, DOT]]);
  // Shown again without a change, it keeps its time.
  time.now += 60_000;
  await again.set(GARDEN, review, none);
  await again.set(undefined, review, none);
  expect(again.names().list).toContainEqual(past);
  expect(again.names().live).toBe("");
});

test("without a name nothing is kept, and only what is listed can be had", async () => {
  const folder = await place();
  const { all } = await canvases(folder);
  await all.set(undefined, toReview({ title: "Private" }), none);
  await all.save();
  expect(await readdir(join(folder, "canvases"))).toEqual([]);
  expect(all.names()).toEqual({ live: "", list: [], more: 0 });
  await writeFile(join(folder, "secret.json"), JSON.stringify({ id: "x", name: "x" }));
  for (const id of ["../secret", "secret", "", "garden"])
    expect(await all.take(id)).toBeUndefined();
});

test("what changes all the time is written only now and then", async () => {
  const folder = await place();
  const { time, all } = await canvases(folder);
  const title = async () =>
    JSON.parse(await readFile(join(folder, "canvases/garden.json"), "utf8")).review.title;
  for (let i = 0; i < 40; i++) {
    await all.set(GARDEN, toReview({ title: `Second ${i}` }), none);
    expect(await title()).toBe(i < 30 ? "Second 0" : "Second 30");
    time.now += 1000;
  }
  await all.save();
  expect(await title()).toBe("Second 39");
  // Also if the last change is followed by nothing new.
  const [one, two] = ["One", "Two"].map((title) => toReview({ title }));
  time.now += 31_000;
  await all.set(GARDEN, one!, none);
  time.now += 5000;
  await all.set(GARDEN, two!, none);
  expect(await title()).toBe("One");
  time.now += 26_000;
  await all.set(GARDEN, two!, none);
  expect(await title()).toBe("Two");
});

test("what changes while it's being saved isn't lost", async () => {
  const folder = await place();
  const { said, all } = await canvases(folder);
  await all.set(GARDEN, toReview({ title: "0" }), none);
  for (let i = 1; i < 30; i++) {
    await all.set(GARDEN, toReview({ title: `${i}` }), none);
    const saving = [all.save(), all.save()];
    for (let turn = 0; turn < 5; turn++) await Promise.resolve(); // Until it has begun.
    await all.set(GARDEN, toReview({ title: `${i}, newer` }), none);
    await Promise.all(saving);
    await all.save();
    const file = await readFile(join(folder, "canvases/garden.json"), "utf8");
    expect(JSON.parse(file).review.title).toBe(`${i}, newer`);
  }
  expect(said).toEqual([]);
});

test("a canvas that can't be deleted stays in the list, and saving goes on", async () => {
  const folder = await place();
  const { all } = await canvases(folder);
  await all.set(GARDEN, toReview({ title: "Beds" }), none);
  await all.set(POND, toReview({ title: "One" }), none);
  await chmod(join(folder, "canvases"), 0o500);
  expect(await all.command("forget garden")).toBe(
    "This canvas couldn't be deleted. It's still there.",
  );
  expect((await all.take("garden"))!.review.title).toBe("Beds");
  await chmod(join(folder, "canvases"), 0o700);
  await all.set(POND, toReview({ title: "Two" }), none);
  await all.save();
  const file = await readFile(join(folder, "canvases/pond.json"), "utf8");
  expect(JSON.parse(file).review.title).toBe("Two");
  expect(await all.command("forget garden")).toBe("Deleted for good.");
});

test("a canvas is deleted whole, also while it's saved for the first time", async () => {
  const folder = await place();
  const { all } = await canvases(folder);
  // The disk didn't take it at first, so it's saved only after another one is shown.
  await chmod(join(folder, "canvases"), 0o500);
  await all.set(GARDEN, toReview({ title: "Beds" }), none);
  await all.set(POND, toReview({ title: "Pond" }), none);
  await chmod(join(folder, "canvases"), 0o700);
  const saving = all.save();
  expect(await all.command("forget garden")).toBe("Deleted for good.");
  await saving;
  await all.save();
  expect(await readdir(join(folder, "canvases"))).toEqual(["pond.json"]);
});

test("the page marks what is on the screen, whatever happens to the connection", async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "page-alone.ts")], {
    stderr: "ignore",
    timeout: 15_000,
  });
  const lines = (await new Response(child.stdout).text()).trim().split("\n");
  const lost = ""; // The last state stays below "Refreshing…" at first.
  expect(lines.map((one) => JSON.parse(one))).toEqual([
    ["clicked", "pond", "pond", "Opening it"],
    ["lost before it came", "pond", "pond", lost],
    ["connected again", "pond", "pond", ""],
    ["came", "garden", "garden", ""],
    ["something new for everybody", "garden", "garden", ""],
    ["lost with it on the screen", "garden", "garden", lost],
    ["back to now", "pond", "pond", lost],
    ["doesn't fit", "pond", "pond", "This canvas can't be shown"],
    ["can't be had", "pond", "pond", "This canvas can't be shown any more"],
    ["never came", "pond", "pond", "It didn't come. Try it again."],
    ["came too late", "pond", "pond", "It didn't come. Try it again."],
  ]);
});

test("nothing is deleted by itself; the latest 50 are listed, and how many more there are", async () => {
  const folder = await place();
  const { time, all } = await canvases(folder);
  for (let i = 0; i < 53; i++) {
    time.now += 60 * 86_400_000;
    await all.set({ id: `c${i}`, name: `Canvas ${i}` }, toReview({ title: "x" }), none);
  }
  await all.save();
  const { list, more } = all.names();
  expect([list.length, more, list[0]!.id, list[1]!.id]).toEqual([50, 3, "c52", "c51"]);
  expect(await readdir(join(folder, "canvases"))).toHaveLength(53);
});

test("a file that can't be read is put aside, never written over", async () => {
  const folder = await place();
  const first = await canvases(folder);
  await writeFile(join(folder, "canvases/garden.json"), "{ broken");
  const all = await first.open();
  expect(all.names().list).toEqual([]);
  expect(first.said).toHaveLength(1);
  await all.set(GARDEN, toReview({ title: "New" }), none);
  await all.save();
  const files = await readdir(join(folder, "canvases"));
  expect(files.filter((one) => one.includes("broken"))).toHaveLength(1);
  expect(files).toContain("garden.json");
  expect(await all.command("list")).toContain("can't be read: garden.json.broken-");
  await all.set(POND, toReview({ title: "Pond" }), none);
  await all.command("forget garden");
  expect(await readdir(join(folder, "canvases"))).toEqual(["pond.json"]);
});

test("a disk that takes nothing is said once and stops nothing", async () => {
  const folder = await place();
  const { time, said, all } = await canvases(folder);
  await chmod(join(folder, "canvases"), 0o500);
  for (let i = 0; i < 3; i++) {
    await all.set(GARDEN, toReview({ title: `${i}` }), none);
    time.now += 31_000;
  }
  const line = (id: string) =>
    `problem: the canvas "${id}" can't be kept on this Mac; it's tried again`;
  expect(said).toEqual([line("garden")]);
  // The one before isn't lost, and goes to the disk as soon as it can.
  await all.set(POND, toReview({ title: "Pond" }), none);
  expect(said).toEqual([line("garden"), line("pond")]);
  expect((await all.take("garden"))!.review.title).toBe("2");
  await chmod(join(folder, "canvases"), 0o700);
  await all.save();
  expect((await readdir(join(folder, "canvases"))).sort()).toEqual(["garden.json", "pond.json"]);
});

test("commands: list, open for everybody, close, forget", async () => {
  const { all } = await canvases(await place());
  expect(await all.command("list")).toBe("No canvas is kept.");
  await all.set(GARDEN, toReview({ title: "Beds" }), none);
  await all.set(POND, toReview({ title: "Pond" }), none);
  expect(await all.command("list")).toContain("Garden plan");
  for (const one of ["", "x", "open", "forget", "forget nothing", "list a", "open a b"])
    expect(await all.command(one)).toEndWith("Nothing was done.");
  await all.command("open garden");
  expect(all.opened?.review.title).toBe("Beds");
  expect(all.names().live).toBe("garden");
  for (const one of ["garden", "pond"])
    expect(await all.command(`forget ${one}`)).toContain("being shown");
  await all.command("close");
  expect(all.names().live).toBe("pond");
  // Once the command goes on with it, or with another one, that is what everybody sees.
  for (const next of [GARDEN, { id: "new", name: "New" }]) {
    await all.set(POND, toReview({ title: "Pond" }), none);
    await all.command("open garden");
    await all.set(POND, toReview({ title: "Pond" }), none);
    expect(all.opened).toBeDefined();
    await all.set(next, toReview({ title: "Goes on" }), none);
    expect(all.opened).toBeUndefined();
    expect(all.names().live).toBe(next.id);
  }
  await all.set(POND, toReview({ title: "Pond" }), none);
  await all.command("forget new");
  expect(await all.command("forget garden")).toBe("Deleted for good.");
  expect(all.names().list).toEqual([POND]);
  expect(await all.take("garden")).toBeUndefined();
});

test("a new link lists only what is shown from then on, and what the agent adds", async () => {
  const folder = await place();
  const { all } = await canvases(folder);
  const SHED = { id: "shed", name: "The shed" };
  for (const one of [GARDEN, SHED, POND]) await all.set(one, toReview({ title: one.name }), none);
  await all.save();
  // The same link after a new start: as before.
  expect((await Canvases.open(folder, "code")).names().list).toHaveLength(3);
  const fresh = await Canvases.open(folder, "new code");
  expect(fresh.names()).toEqual({ live: "", list: [], more: 0 });
  await fresh.set(POND, toReview({ title: "The pond" }), none);
  expect(fresh.names().list).toEqual([POND]);
  // Not even with its id, and nothing is lost on the Mac.
  for (const id of ["garden", "shed"]) expect(await fresh.take(id)).toBeUndefined();
  expect(await fresh.command("list")).toContain("Garden plan  (not in the page's list)");
  await fresh.command("open garden");
  await fresh.command("close");
  expect((await fresh.take("garden"))!.review.title).toBe("Garden plan");
  expect(await fresh.take("shed")).toBeUndefined();
  await fresh.command("add shed");
  expect(
    fresh
      .names()
      .list.map((one) => one.id)
      .sort(),
  ).toEqual(["garden", "pond", "shed"]);
  // Also through a new start, and the link before gets nothing back.
  expect((await Canvases.open(folder, "new code")).names().list).toHaveLength(3);
  expect((await Canvases.open(folder, "code")).names().list).toEqual([]);
  await writeFile(join(folder, "listed.json"), "{ broken");
  expect((await Canvases.open(folder, "new code")).names().list).toEqual([]);
});

test("an id that is used again after a new link never leads to what it was before", async () => {
  const folder = await place();
  const { time, all } = await canvases(folder);
  await all.set(GARDEN, toReview({ title: "Before" }), none);
  await all.save();
  const again = () =>
    Canvases.open(
      folder,
      "new code",
      () => {},
      () => time.now,
    );
  // Asked for at each moment while the new state comes in.
  const fresh = await again();
  const got: (string | undefined)[] = [];
  let busy = true;
  const asking = (async () => {
    for (; busy; await new Promise(setImmediate))
      got.push((await fresh.take("garden"))?.review.title);
  })();
  await fresh.set(POND, toReview({ title: "Pond" }), none);
  time.now += 5000;
  await fresh.set(GARDEN, toReview({ title: "After" }), none);
  await Bun.sleep(5);
  busy = false;
  await asking;
  expect(got).toContain("After");
  expect(got).not.toContain("Before");
  // Killed at once and started again.
  expect((await (await again()).take("garden"))!.review.title).toBe("After");
});

test("what isn't on the disk isn't listed after a new start", async () => {
  const folder = await place();
  const { time, all } = await canvases(folder);
  await all.set(GARDEN, toReview({ title: "Before" }), none);
  await all.save();
  const again = () =>
    Canvases.open(
      folder,
      "new code",
      () => {},
      () => time.now,
    );
  const fresh = await again();
  await chmod(join(folder, "canvases"), 0o500);
  await fresh.set(GARDEN, toReview({ title: "After" }), none);
  await fresh.command("add garden");
  expect((await fresh.take("garden"))!.review.title).toBe("After");
  expect(await (await again()).take("garden")).toBeUndefined();
  await chmod(join(folder, "canvases"), 0o700);
  await fresh.save();
  expect((await (await again()).take("garden"))!.review.title).toBe("After");
});

test("the program with --new-link: a page can't open an older canvas", async () => {
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const folder = await place();
  const data = join(folder, "data.json");
  const links: string[] = [];
  for (const [canvas, newLink] of [
    [GARDEN, false],
    [POND, true],
  ] as const) {
    await writeFile(data, JSON.stringify({ canvas, title: canvas.name }));
    const [said, ending]: [string[], AbortController] = [[], new AbortController()];
    const command = ["/bin/cat", data];
    const running = start(
      {
        ...{ page: "https://example.com/canvas/", command, folder, everyMs: 50, newLink },
        ways: { brokers: [broker.url], stun: [] },
      },
      (text) => void said.push(text),
      ending.signal,
    );
    while (!said.some((one) => one.startsWith("showing"))) await Bun.sleep(20);
    links.push((await readFile(join(folder, "link.txt"), "utf8")).split("#")[1]!);
    const { link, got } = await visit(links.at(-1)!, broker.url, `pg-${links.length}`);
    while (got.at(-1)?.type !== "show") await Bun.sleep(20);
    if (newLink) {
      link.send({ v: 1, type: "live.want", id: "garden" });
      while (got.at(-1)?.type !== "kept") await Bun.sleep(20);
      expect(got.at(-1)).not.toHaveProperty("review");
      expect(JSON.stringify(got)).not.toContain("Garden plan");
    }
    ending.abort();
    await running;
  }
  expect(links[0]).not.toBe(links[1]);
  expect(await readdir(join(folder, "canvases"))).toContain("garden.json");
});

test("a page gets an older one for itself, the agent opens one for all", async () => {
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const folder = await place();
  const data = join(folder, "data.json");
  const pics = { title: "P", items: [{ src: `data:image/png;base64,${DOT}`, text: "a" }] };
  const give = (canvas: object, title: string, more = {}) =>
    writeFile(data, JSON.stringify({ canvas, title, ...more }));
  await give(GARDEN, "Beds", { pics });
  const [said, ending]: [string[], AbortController] = [[], new AbortController()];
  const running = start(
    {
      ...{ page: "https://example.com/canvas/", command: ["/bin/cat", data], folder, everyMs: 50 },
      ways: { brokers: [broker.url], stun: [] },
    },
    (text) => void said.push(text),
    ending.signal,
  );
  cleanup.push(async () => (ending.abort(), await running));
  const until = async (what: string, right: () => unknown) => {
    for (const end = Date.now() + 10_000; !(await right()); await Bun.sleep(20))
      if (Date.now() > end) throw new Error(`Never came: ${what}`);
  };
  await until("the link", () => said.some((one) => one.startsWith("showing")));
  const hash = (await readFile(join(folder, "link.txt"), "utf8")).split("#")[1]!;
  await until("its file", async () => (await readdir(join(folder, "canvases"))).length > 0);
  await give(POND, "Pond");
  await Bun.sleep(300);
  const [one, other] = [
    await visit(hash, broker.url, "pg-1"),
    await visit(hash, broker.url, "pg-2"),
  ];
  for (const { got } of [one, other]) {
    await until("the view", () => got.at(-1)?.type === "show");
    expect(got.map((body) => body.type)).toEqual(["names", "show"]);
    expect(got[0]).toMatchObject({ live: "pond", list: [POND, GARDEN] });
  }
  // Only the page that asks gets it, with its picture. Of many in a row only the last is answered.
  for (const id of ["pond", "nothing", "garden"]) one.link.send({ v: 1, type: "live.want", id });
  const last = <T extends Body["type"]>(got: Body[], type: T) =>
    got.findLast((body) => body.type === type) as Extract<Body, { type: T }> | undefined;
  await until("the older one", () => last(one.got, "kept")?.id === "garden");
  expect(last(one.got, "kept")!.review!.title).toBe("Beds");
  expect(last(one.got, "picture")).toBeDefined();
  expect(last(one.got, "show")!.review.title).toBe("Pond");
  one.link.send({ v: 1, type: "live.want", id: "../room" });
  await until("no such one", () => last(one.got, "kept")?.id === "../room");
  expect(last(one.got, "kept")!.review).toBeUndefined();
  expect(other.got).toHaveLength(2);
  // However often it asks, it gets one each half second, and nothing for no id.
  const count = () => one.got.filter((body) => body.type === "kept").length;
  await Bun.sleep(600);
  const before = count();
  for (let i = 0; i < 100; i++)
    one.link.send({ v: 1, type: "live.want", id: i % 2 ? "" : "garden" });
  await Bun.sleep(1300);
  expect(count() - before).toBeGreaterThan(0);
  expect(count() - before).toBeLessThanOrEqual(3);
  // For all, also while the command fails.
  const file = new RunningFile(folder);
  await writeFile(data, "{ broken");
  await until("the note", () => last(other.got, "show")!.late);
  expect(await file.tell("canvas open garden")).toBe("Everybody sees this canvas now.");
  await until("it for the other", () => last(other.got, "show")!.review.title === "Beds");
  expect(last(other.got, "show")!.late).toBe(false);
  await give(POND, "Pond");
  expect(last(other.got, "names")!.live).toBe("garden");
  await file.tell("canvas close");
  await until("the present one", () => last(other.got, "show")!.review.title === "Pond");
  expect(said.filter((text) => text.startsWith("problem"))).toHaveLength(1);
  // The last state is kept at the end, too.
  ending.abort();
  await running;
  expect(await readdir(join(folder, "canvases"))).toContain("pond.json");
});
