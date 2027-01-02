// Runs the public page's program without a browser, with stand-ins for the connection, the view and the
// list, and prints after each step what is on the screen, what is marked and what the note says. In a
// process of its own, because the stand-ins hold for all modules. Used by kept.test.ts.
import { mock } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRoom } from "../live/keys.ts";
import type { Names } from "../live/canvases.ts";
import { type Review, toReview } from "../live/review.ts";
import { sign, toHash } from "../live/signed.ts";

const folder = await mkdtemp(join(tmpdir(), "agent-canvas-page-"));
const room = await openRoom(folder);
await rm(folder, { recursive: true });

const places: Record<string, Record<string, unknown>> = {};
let state: (state: string, text?: string) => void = () => {};
let frame: (frame: Record<string, unknown>) => void = () => {};
const sent: Record<string, unknown>[] = [];
let [screen, marked, fits] = ["", "", true];
let choose: (id: string) => void = () => {};
const place = () => ({
  classList: { add() {}, remove() {} },
  querySelector: () => null,
  addEventListener() {},
});
Object.assign(globalThis, {
  window: globalThis,
  innerWidth: 1280,
  innerHeight: 720,
  document: {
    getElementById: (id: string) => (places[id] ??= place()),
    querySelector: () => null,
    documentElement: { dataset: {} },
    addEventListener() {},
    visibilityState: "hidden",
  },
  location: { hash: `#${toHash(room.code, room.publicKey)}`, hostname: "example.com", reload() {} },
  history: { state: null },
  addEventListener() {},
});
// Nobody waits ten seconds here.
const later = setTimeout;
globalThis.setTimeout = ((what: () => void, ms: number) =>
  later(what, ms === 10_000 ? 100 : ms)) as typeof setTimeout;
void mock.module("../live/view.ts", () => ({
  isTooLong: () => false,
  offerPages() {},
  showReview(_: unknown, review: Review) {
    if (!fits) return "title";
    screen = review.title;
    return undefined;
  },
}));
void mock.module("../live/newer.ts", () => ({
  loadNewer() {},
  restart() {},
  watchForNewer() {},
}));
void mock.module("../live/names.ts", () => ({
  showNames(_: unknown, { live }: Names, chosen: string, what: typeof choose) {
    marked = chosen || live;
    choose = what;
  },
}));
const { run } = await import("../live/page.ts");
run(() => ({
  onState: (what) => void (state = what as typeof state),
  onFrame: (what) => void (frame = what),
  send: (one) => void sent.push(one),
  close() {},
  async connect() {},
}));
await Bun.sleep(30);

let n = 0;
const give = async (body: object) => {
  const { nonce } = sent.findLast((one) => one.type === "live.hello") as { nonce: string };
  const signed = await sign(room.signWith, nonce, { n: ++n, ...body } as never);
  frame({ ...signed });
  await Bun.sleep(10);
};
const garden = () => give({ type: "kept", id: "garden", review: toReview({ title: "garden" }) });
const connect = async () => {
  n = 0;
  state("connected");
  const list = [
    { id: "pond", name: "Pond" },
    { id: "garden", name: "Garden", changed: 1 },
  ];
  await give({ type: "names", live: "pond", list, more: 0 });
  await give({ type: "show", review: toReview({ title: "pond" }), late: false });
};
const tell = (step: string) =>
  console.log(JSON.stringify([step, screen, marked, places.link?.textContent ?? ""]));

await connect();
choose("garden");
tell("clicked");
state("gone");
tell("lost before it came");
await connect();
tell("connected again");
choose("garden");
await garden();
tell("came");
await give({ type: "show", review: toReview({ title: "pond" }), late: false });
tell("something new for everybody");
state("gone");
tell("lost with it on the screen");
choose("");
tell("back to now");
await connect();
choose("garden");
fits = false;
await garden();
fits = true;
tell("doesn't fit");
choose("garden");
await give({ type: "kept", id: "garden" });
tell("can't be had");
choose("garden");
await Bun.sleep(200);
tell("never came");
await garden();
tell("came too late");
process.exit(0);
