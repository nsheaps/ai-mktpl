import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRoom } from "../live/keys.ts";
import { toReview } from "../live/review.ts";
import { LiveRoom } from "../live/room.ts";

const NONCE = "0123456789abcdef0123456789abcdef";

/** A room without a network, with one page in it. */
async function room() {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-room-"));
  const opened = await openRoom(folder);
  await rm(folder, { recursive: true });
  type Events = { frame(id: string, frame: object): void; gone(id: string): void };
  let events: Events | undefined;
  const sent: { body: string }[] = [];
  class Link {
    constructor(options: { events: Events }) {
      events = options.events;
    }
    send(_: string, frame: { body: string }) {
      sent.push(frame);
    }
  }
  const said: string[] = [];
  const say = (text: string) =>
    void (/^(too long|fits|opened|closed)/.test(text) && said.push(text));
  const live = new LiveRoom(
    (events) => new Link({ events }) as never,
    opened,
    say,
    undefined,
    200,
    40,
  );
  events!.frame("a", { v: 1, type: "live.hello", nonce: NONCE });
  const frame = (id: string, one: object) => events!.frame(id, one);
  return { live, said, sent, frame, gone: (id: string) => events!.gone(id) };
}

test("what doesn't fit is said once for each text, and not often", async () => {
  const { live, said, sent, frame } = await room();
  const show = async (text: string) => {
    live.show(toReview({ title: "Beds", columns: [{ text }] }), new Map());
    await Bun.sleep(20);
    const { n } = JSON.parse(sent.at(-1)!.body);
    frame("a", { v: 1, type: "live.long", n, width: 390, height: 844 });
  };
  await show("one");
  await show("one");
  expect(said).toHaveLength(1);
  // Of the next two only the one that is still shown afterwards.
  await show("two");
  await show("three");
  expect(said).toHaveLength(1);
  await Bun.sleep(250);
  expect(said).toHaveLength(2);
  await Bun.sleep(250);
  await show("three");
  expect(said).toHaveLength(2);
  await show("two");
  expect(said).toHaveLength(3);
  expect(said.join()).not.toMatch(/Beds|one|two|three/);
});

test("that all fits again is said once, for the same screen, and only after it didn't", async () => {
  const { live, said, sent, frame } = await room();
  const show = async (text: string, type: string, width = 1280) => {
    live.show(toReview({ title: "Beds", columns: [{ text }] }), new Map());
    await Bun.sleep(20);
    const { n } = JSON.parse(sent.at(-1)!.body);
    frame("a", { v: 1, type: `live.${type}`, n, width, height: 720 });
  };
  await show("one", "fits");
  expect(said).toEqual([]);
  await show("two", "long");
  await show("three", "fits", 390);
  expect(said).toHaveLength(1);
  await show("four", "fits");
  await show("five", "fits");
  expect(said.slice(1)).toEqual(["fits again: all of it can be seen on the screen of 1280x720"]);
  // The same text once more is news again, but not before its time.
  await show("two", "long");
  expect(said).toHaveLength(2);
  await Bun.sleep(250);
  expect(said).toHaveLength(3);
});

test("only a number in the list is said to be opened, and not often", async () => {
  const { live, said, frame } = await room();
  const open = (number: unknown, id = "a") => frame(id, { v: 1, type: "live.opened", number });
  const items = [
    { id: "7", text: "The secret pond" },
    { id: "12", text: "The fence" },
    { id: "x", text: "y" },
  ];
  open("7");
  live.show(toReview({ title: "T", kind: "progress", cols: [{ h: "", items }] }), new Map());
  for (const wrong of ["8", "x", "", 7, "7\n", ["7"], null]) open(wrong);
  open("7", "somebody who never said hello");
  expect(said).toEqual([]);
  open("7");
  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith("opened: number 7, on one page.");
  expect(said[0]).not.toContain("pond");
  // Of several in a row only the last one.
  open("12");
  open("7");
  open("12");
  expect(said).toHaveLength(1);
  await Bun.sleep(60);
  expect(said).toHaveLength(2);
  expect(said[1]).toContain("number 12,");
  await Bun.sleep(60);
  frame("a", { v: 1, type: "live.closed", number: "12" });
  expect(said[2]).toStartWith("closed: number 12, on one page.");
  // Too many: that is said, too, but only once.
  for (let i = 0; i < 40; i++) {
    await Bun.sleep(45);
    open("7");
  }
  expect(said).toHaveLength(31);
  expect(said[30]).toContain("it isn't said which one");
});

test("what is open now is known for each page, without a word of what stands there", async () => {
  const { live, said, frame, gone } = await room();
  const send = (id: string, type: string, number: string, more = {}) =>
    frame(id, { v: 1, type: `live.${type}`, number, ...more });
  const items = [
    { id: "7", text: "The secret pond" },
    { id: "12", text: "The fence" },
  ];
  const list = toReview({ title: "T", kind: "progress", cols: [{ h: "", items }] });
  live.show(list, new Map());
  expect(live.openNow()).toBe("");
  send("a", "opened", "99");
  send("stranger", "opened", "7");
  expect(live.openNow()).toBe("");
  send("a", "opened", "12");
  expect(live.openNow()).toBe(
    "Open on the canvas now: number 12 (for less than a minute). Somebody with the link opened it; that's no yes to anything.",
  );
  expect(live.openNow(Date.now() + 3.5 * 60_000)).toContain("number 12 (for 3 min).");
  frame("b", { v: 1, type: "live.hello", nonce: NONCE });
  // Back over a new connection: known, but not said once more.
  send("b", "opened", "7", { again: true });
  await Bun.sleep(100);
  expect(said).toHaveLength(1);
  expect(live.openNow()).toContain("number 12 (for less than a minute) on one page, number 7 (");
  expect(live.openNow()).not.toMatch(/pond|fence/);
  send("a", "closed", "12");
  expect(live.openNow()).toContain("now: number 7 (");
  gone("b");
  expect(live.openNow()).toBe("");
  send("a", "opened", "7");
  for (const id of ["c", "d", "e", "f", "g"]) {
    frame(id, { v: 1, type: "live.hello", nonce: NONCE });
    send(id, "opened", "7", { again: true });
  }
  expect(live.openNow().match(/number 7/g)).toHaveLength(4);
  expect(live.openNow()).toContain(" on others, and 2 more. Somebody");
  live.show(toReview({ ...list, columns: [{ entries: [items[1]] }] }), new Map());
  expect(live.openNow()).toBe("");
});
