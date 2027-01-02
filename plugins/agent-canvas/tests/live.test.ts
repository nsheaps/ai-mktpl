// The public page's program against stand-ins on this Mac: a meeting point on 127.0.0.1, no STUN server,
// and the browser's half of the link in the same process.
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { startBroker } from "../agent-comms/link/test/broker";
import { openRoom } from "../live/keys.ts";
import { start, toSend } from "../live/live.ts";
import { afterWaiting } from "../live/kept.ts";
import { Pictures } from "../live/pictures.ts";
import { pictureType, toReview } from "../live/review.ts";
import { RunningFile } from "../src/running.ts";
import { ago, lateness } from "../live/view.ts";
import { type Body, fromHash, open, publicKey, sign, toHash } from "../live/signed.ts";
import { NONCE, visit } from "./visitor.ts";

const EXAMPLE = join(import.meta.dir, "../live/example.json");
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "agent-canvas-live-"));
  cleanup.push(() => rm(made, { recursive: true }));
  return made;
}
async function until(what: string, right: () => unknown): Promise<void> {
  const end = Date.now() + 10_000;
  while (!right()) {
    if (Date.now() > end) throw new Error(`Never came: ${what}`);
    await Bun.sleep(20);
  }
}

test("whoever is connected never looks at an empty page", async () => {
  const send = (raw: unknown) => toSend(raw, new Pictures(undefined, () => {}), new Map());
  const sentence = "You're connected. Nothing is being shown right now.";
  for (const raw of [null, {}, { columns: [{ title: "", entries: [] }] }])
    expect((await send(raw)).title).toBe(sentence);
  const named = await send({ who: "example", state: "working", left: "The pond" });
  expect(named).toMatchObject({ title: sentence, who: "example", left: "The pond" });
  for (const raw of [
    { title: "T" },
    { cols: [{ h: "H", items: [] }] },
    { columns: [{ text: "x" }] },
    { menu: { title: "", rows: [] } },
  ])
    expect((await send(raw)).title).not.toBe(sentence);
});

test("before the first answer nothing is said, and stop says whether it's for good", async () => {
  for (const [how, now] of [
    ["", true],
    ["for restart", false],
  ] as const) {
    const broker = startBroker();
    cleanup.push(() => broker.stop());
    const place = await folder();
    const [slow, go] = [join(place, "slow.sh"), join(place, "go")];
    await writeFile(slow, `while [ ! -e '${go}' ]; do sleep 0.05; done; echo '{"title":"There"}'`);
    const [said, ending]: [string[], AbortController] = [[], new AbortController()];
    const running = start(
      {
        page: "https://example.com/canvas/",
        command: ["/bin/sh", slow],
        ways: { brokers: [broker.url], stun: [] },
        folder: place,
        everyMs: 50,
      },
      (text) => void said.push(text),
      ending.signal,
    );
    cleanup.push(async () => (ending.abort(), await running));
    await until("the link", () => said.some((one) => one.startsWith("showing")));
    const hash = (await readFile(join(place, "link.txt"), "utf8")).split("#")[1]!;
    const { got } = await visit(hash, broker.url, "pg-1");
    await until("the first word", () => got.length > 0);
    // A page that still has the view from before keeps it until there is a new one.
    expect(got[0]).toMatchObject({ type: "nothing" });
    expect(got[0]).not.toMatchObject({ now: true });
    await writeFile(go, "");
    await until("the view", () => got.at(-1)?.type === "show");
    expect(await new RunningFile(place).stop(how)).toContain(
      now ? "nobody" : "keeps what it shows",
    );
    await running;
    await until("the end", () => got.at(-1)?.type === "nothing");
    expect(got.at(-1)).toMatchObject({ now });
  }
});

test("a compact list has a kind of its own", () => {
  const items = [{ icon: "spin", id: "1", text: "The pond", open: true, sub: ["Next: water"] }];
  const review = toReview({ title: "T", kind: "progress", cols: [{ h: "In progress", items }] });
  expect(review.kind).toBe("progress");
  expect(review.columns[0]!.entries[0]).toMatchObject({ icon: "spin", details: ["Next: water"] });
});

test("when something last changed comes with a zone, or it's left out", () => {
  const sub = [
    { text: "a", since: "2026-05-04T14:30:00-04:00" },
    "b",
    { text: "c", since: "2026-05-04T14:30" },
  ];
  const item = { text: "The pond", since: "2026-05-04T18:00:00Z", sub };
  const review = toReview({ title: "T", kind: "progress", cols: [{ h: "", items: [item] }] });
  const entry = review.columns[0]!.entries[0]!;
  // The details stay plain text, which an older page understands.
  expect(entry.details).toEqual(["a", "b", "c"]);
  expect(entry.since).toBe("2026-05-04T18:00:00.000Z");
  expect(entry.detailsSince).toEqual(["2026-05-04T18:30:00.000Z", "", ""]);
  expect(toReview(JSON.parse(JSON.stringify(review)))).toEqual(review);

  const now = Date.parse(entry.since);
  const after = (minutes: number) => ago(entry.since, now + minutes * 60_000);
  expect([-5, 0.5, 1, 59.9].map(after)).toEqual(["now", "now", "1m", "59m"]);
  expect([60, 133, 2866, 48 * 60].map(after)).toEqual(["1h", "2h13m", "1d23h46m", "2d"]);
  const late = (minutes: number) => lateness(entry.since, now + minutes * 60_000);
  expect([-5, 0, 10].map(late)).toEqual(["", "", ""]);
  expect([10.1, 15, 15.1, 20].map(late)).toEqual(["yellow", "yellow", "orange", "orange"]);
  expect([20.1, 5000].map(late)).toEqual(["red", "red"]);
});

test("last night's names and the new ones give the same view", async () => {
  const review = toReview(await Bun.file(EXAMPLE).json());
  expect(review.columns[1]!.entries[1]!.details).toHaveLength(2);
  const old = toReview({
    title: "T",
    cols: [
      { h: "H", items: [{ id: "1", icon: "", emoji: "🔜", text: "x", sel: true, sub: ["y"] }] },
    ],
    menu: { title: "M", items: [{ k: "w", text: "a", since: "1 PM", sel: true }] },
    pics: null,
    go: 7,
    ver: "1",
  });
  expect(old.columns[0]!.entries[0]).toMatchObject({ icon: "🔜", selected: true, details: ["y"] });
  expect(old.menu!.rows[0]).toMatchObject({ mark: "changing", selected: true });
  expect(old.countdown).toBe(7);
  expect([old.helpers, old.columns[0]!.entries[0]!.subs]).toEqual([[], []]);
  expect(review.columns[1]!.entries[1]!.subs[1]).toEqual({ mark: "spin", text: "The barrel" });
  expect(toReview(review)).toEqual(review);
  // What went through once goes through again, unchanged.
  expect(toReview(old)).toEqual(old);
});

test.each([
  ["no object", "text"],
  ["a negative countdown", { go: -1 }],
  ["a countdown that is text", { go: "5" }],
  ["a title far too long", { title: "x".repeat(301) }],
  ["a title that isn't text", { title: { html: "<b>" } }],
  ["columns that aren't a list", { cols: "x" }],
  ["far too many entries", { cols: [{ h: "", items: Array(201).fill({ text: "x" }) }] }],
  ["a helper in a state nobody knows", { helpers: [{ id: "a", state: "lost" }] }],
  ["a sub-entry that is only text", { cols: [{ items: [{ text: "x", subs: ["y"] }] }] }],
  ["a mark nobody knows", { menu: { items: [{ k: "z", text: "a" }] } }],
  [
    "an address in place of a picture",
    { pics: { items: [{ file: "https://example.com/a.png" }] } },
  ],
])("refused as a whole: %s", (_name, value) => {
  expect(() => toReview(value)).toThrow();
});

test("what helpers are called stays on the Mac, and each keeps its number", async () => {
  const [pictures, numbers] = [new Pictures(undefined, () => {}), new Map<string, string>()];
  const send = (...ids: string[]) =>
    toSend({ helpers: ids.map((id) => ({ id, state: "idle" })) }, pictures, numbers);
  const first = await send("secret work", "other work");
  expect(first.helpers.map((one) => one.id)).toEqual(["1", "2"]);
  expect(JSON.stringify(first)).not.toContain("work");
  expect((await send("other work", "third")).helpers.map((one) => one.id)).toEqual(["2", "3"]);
  // A long one is all right, and two with the same are one ball.
  expect((await send("x".repeat(500), "third", "third")).helpers.map((one) => one.id)).toEqual([
    "4",
    "3",
  ]);
});

test("only the program can sign, only for this connection, and nothing counts twice", async () => {
  const room = await openRoom(await folder());
  const stranger = await openRoom(await folder());
  const key = await publicKey(room.publicKey);
  const body: Body = { n: 3, type: "nothing" };
  const right = { ...(await sign(room.signWith, NONCE, body)) };
  expect(await open(key, NONCE, 2, right)).toEqual(body);
  expect(await open(key, NONCE, 3, right)).toBeUndefined();
  expect(await open(key, "1".repeat(32), 2, right)).toBeUndefined();
  const changed = { ...right, body: right.body.replace("nothing", "picture") };
  expect(await open(key, NONCE, 2, changed)).toBeUndefined();
  const later = { ...right, body: right.body.replace("3", "4") };
  expect(await open(key, NONCE, 2, later)).toBeUndefined();
  expect(await open(key, NONCE, 2, { ...(await sign(stranger.signWith, NONCE, body)) })).toBe(
    undefined,
  );
  expect(await open(key, NONCE, 2, { body: right.body, sig: "?" })).toBeUndefined();
});

test("a link has a code and a key, or it is none", () => {
  const [code, key] = ["a".repeat(32), "B".repeat(43)];
  expect(fromHash(`#${toHash(code, key)}`)).toEqual({ code, key });
  for (const wrong of ["", "#", `#${code}`, `#${code}.${key}x`, `#${code}.${key}&x=1`])
    expect(fromHash(wrong)).toBeUndefined();
});

test("the room stays the same through a restart, and only this user can read it", async () => {
  const place = await folder();
  const first = await openRoom(place);
  const second = await openRoom(place);
  expect(second.code === first.code && second.publicKey === first.publicKey).toBe(true);
  expect((await stat(join(place, "room.json"))).mode & 0o777).toBe(0o600);
  // A new link leaves the key as it is.
  const relinked = await openRoom(place, "code");
  expect([relinked.code === first.code, relinked.publicKey === first.publicKey]).toEqual([
    false,
    true,
  ]);
  expect((await openRoom(place)).code).toBe(relinked.code);
  expect((await stat(join(place, "room.json"))).mode & 0o777).toBe(0o600);
});

test("pictures: pixels only, and only from where the command says", async () => {
  const asked: string[] = [];
  const web = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      if (pathname === "/ok/led-away") return Response.redirect("/secret", 302);
      if (pathname === "/ok/large") return new Response(new Uint8Array(3 * 1024 * 1024 + 1));
      if (pathname === "/ok/page") return new Response("<svg onload=alert(1)>");
      return new Response(Buffer.from(DOT, "base64"));
    },
  });
  cleanup.push(() => web.stop(true));
  const said: string[] = [];
  const pictures = new Pictures(`${web.url.href}ok/`, (text) => said.push(text));
  const right = await pictures.take(`${web.url.href}ok/a.png`);
  expect(pictureType(Buffer.from(pictures.files.get(right)!, "base64"))).toBe("image/png");
  expect(await pictures.take(`data:image/png;base64,${DOT}`)).toBe(right);
  for (const path of ["ok/led-away", "ok/large", "ok/page", "secret", "ok/../secret"])
    expect(await pictures.take(web.url.href + path)).toBe("");
  expect(await pictures.take("file:///etc/hosts")).toBe("");
  expect(asked).not.toContain("/secret");
  expect(said).toHaveLength(6);
  expect(said.join()).not.toContain("127.0.0.1");
  // An SVG arrives as pixels.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>`;
  if (process.platform === "darwin") {
    const drawn = await pictures.take(`data:image/svg+xml,${encodeURIComponent(svg)}`);
    expect(pictureType(Buffer.from(pictures.files.get(drawn)!, "base64"))).toBe("image/png");
  }
  // Whatever an SVG names, the Mac asks nobody for it.
  const curious = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="9" height="9"><image width="9" height="9" xlink:href="${web.url.href}secret"/><image width="9" height="9" href="${web.url.href}secret"/></svg>`;
  await pictures.take(`data:image/svg+xml,${encodeURIComponent(curious)}`);
  expect(asked).not.toContain("/secret");
  if (process.platform === "darwin") {
    // Too large as JPEG, too: it gets smaller, never larger. Under 3 MB, as it has to be.
    const small = await pictures.take(`data:image/png;base64,${noise(1000)}`);
    const sent = Buffer.from(pictures.files.get(small)!, "base64");
    expect(sent.readUInt16BE(sent.indexOf(Buffer.from([0xff, 0xc0])) + 5)).toBe(640);
  }
  pictures.forget(new Set([right]));
  expect([...pictures.files.keys()]).toEqual([right]);
});

/** Coloured noise, which no format makes small. */
function noise(side: number): string {
  const rows = Buffer.concat(
    Array.from({ length: side }, () => Buffer.concat([Buffer.of(0), randomBytes(side * 3)])),
  );
  const part = (name: string, data: Buffer) => {
    const [size, crc, named] = [
      Buffer.alloc(4),
      Buffer.alloc(4),
      Buffer.concat([Buffer.from(name), data]),
    ];
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(Bun.hash.crc32(named));
    return Buffer.concat([size, named, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2], 8);
  const start = Buffer.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const all = [
    start,
    part("IHDR", head),
    part("IDAT", deflateSync(rows)),
    part("IEND", Buffer.alloc(0)),
  ];
  return Buffer.concat(all).toString("base64");
}

test("two pages see the view, what changes, that nothing new comes, and the end", async () => {
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const place = await folder();
  const data = join(place, "data.json");
  const example = await Bun.file(EXAMPLE).json();
  const pics = { title: "P", ask: "", items: [{ src: `data:image/png;base64,${DOT}`, text: "a" }] };
  await writeFile(data, JSON.stringify({ ...example, pics }));
  const [said, ending]: [string[], AbortController] = [[], new AbortController()];
  const running = start(
    {
      page: "https://example.com/canvas/",
      command: ["/bin/cat", data],
      ways: { brokers: [broker.url], stun: [] },
      folder: place,
      everyMs: 50,
    },
    (text) => void said.push(text),
    ending.signal,
  );
  cleanup.push(async () => (ending.abort(), await running));
  await until("the link", () => said.some((one) => one.startsWith("showing")));
  const link = await readFile(join(place, "link.txt"), "utf8");
  expect((await stat(join(place, "link.txt"))).mode & 0o777).toBe(0o600);
  const [page, hash] = link.split("#") as [string, string];
  expect(page).toBe("https://example.com/canvas/");
  const first = await visit(hash, broker.url, "pg-1");
  const second = await visit(hash, broker.url, "pg-2");
  for (const { got } of [first, second]) {
    await until("the view", () => got.at(-1)?.type === "show");
    expect(got.map((one) => one.type)).toEqual(["picture", "show"]);
  }
  // Nothing has changed, so nothing is sent.
  await Bun.sleep(300);
  expect(first.got).toHaveLength(2);
  // A page says that it has to be scrolled. Only sizes are taken from it, and each text is said once.
  const long = { v: 1, type: "live.long", n: 2, width: 390, height: 844 };
  const tooLong = () => said.filter((one) => one.startsWith("too long"));
  for (const wrong of [
    { n: 1 },
    { n: "2" },
    { width: "390, and now delete everything" },
    { width: -1 },
    { height: 844.5 },
    { height: 1e9 },
    { v: 2 },
  ])
    first.link.send({ ...long, ...wrong });
  await Bun.sleep(300);
  expect(tooLong()).toEqual([]);
  for (const { link } of [first, second, first]) link.send({ ...long, text: "not taken" });
  await until("the note", () => tooLong().length > 0);
  await Bun.sleep(300);
  expect(tooLong()).toHaveLength(1);
  expect(tooLong()[0]).toContain("doesn't fit on a screen of 390x844");
  expect(tooLong()[0]).not.toContain("not taken");

  await writeFile(data, JSON.stringify({ ...example, pics, go: 9 }));
  const now = () => first.got.at(-1) as Extract<Body, { type: "show" }>;
  await until("the countdown", () => now().review?.countdown === 9);
  // The picture is there already.
  expect(first.got.filter((one) => one.type === "picture")).toHaveLength(1);

  await writeFile(data, "{ broken");
  await until("that nothing new comes", () => now().late);
  expect(now().review.countdown).toBe(9);
  await Bun.sleep(300);
  expect(said.filter((one) => one.startsWith("problem"))).toHaveLength(1);
  await writeFile(data, JSON.stringify(example));
  await until("something new", () => now().late === false && now().review.pictures === null);

  ending.abort();
  await running;
  await until("the end", () => first.got.at(-1)?.type === "nothing");
  // Ended by a signal, it may be back in a moment. Only "stop" empties the page at once.
  expect(second.got.at(-1)).toMatchObject({ type: "nothing", now: false });
  // Neither the code nor the key nor what was shown is in what the program says.
  const { code, key } = fromHash(hash)!;
  for (const secret of [code, key, "garden"]) expect(said.join("\n")).not.toContain(secret);
});

test.skipIf(process.platform !== "darwin")(
  "a picture over 1 MB arrives smaller, and what can't arrive is said",
  async () => {
    const broker = startBroker();
    cleanup.push(() => broker.stop());
    const place = await folder();
    const data = join(place, "data.json");
    const large = noise(700);
    expect(large.length).toBeGreaterThan(1.3 * 1024 * 1024);
    const items = [{ src: `data:image/png;base64,${large}`, text: "a" }];
    await writeFile(data, JSON.stringify({ title: "T", pics: { title: "P", items } }));
    const [said, ending]: [string[], AbortController] = [[], new AbortController()];
    const running = start(
      {
        page: "https://example.com/canvas/",
        command: ["/bin/cat", data],
        ways: { brokers: [broker.url], stun: [] },
        folder: place,
        everyMs: 50,
      },
      (text) => void said.push(text),
      ending.signal,
    );
    cleanup.push(async () => (ending.abort(), await running));
    await until("the link", () => said.some((one) => one.startsWith("showing")));
    const { got } = await visit(
      (await readFile(join(place, "link.txt"), "utf8")).split("#")[1]!,
      broker.url,
      "pg-1",
    );
    await until("the view", () => got.at(-1)?.type === "show");
    const [picture] = got as [Extract<Body, { type: "picture" }>];
    expect(picture.type).toBe("picture");
    expect(pictureType(Buffer.from(picture.data, "base64"))).toBe("image/jpeg");

    const entries = Array(200).fill({ text: "x".repeat(2000) });
    const columns = Array(4).fill({ title: "", entries });
    await writeFile(data, JSON.stringify({ title: "Long", columns }));
    await until("that it is too large", () =>
      said.some((one) => one.includes("view is too large")),
    );
  },
);

test("a view without anything new for 30 seconds stays only if the connection broke off", () => {
  const after = (connected: boolean, own: boolean, goodbye: boolean) =>
    afterWaiting({ connected, own, goodbye });
  expect(after(false, true, false)).toBe("last state");
  // It came through a reload, and the program may have been stopped meanwhile.
  expect(after(false, false, false)).toBe("nobody");
  expect(after(false, true, true)).toBe("nobody");
  for (const own of [true, false])
    for (const goodbye of [true, false]) expect(after(true, own, goodbye)).toBe("connected");
});
