import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../live/live.ts";
import { WRONG_CODE } from "../live/local.ts";
import { type Body, fromHash, open, publicKey } from "../live/signed.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of cleanup.splice(0).reverse()) await one();
});

async function until(what: string, is: () => boolean) {
  for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(10)) if (is()) return;
  throw new Error(`Never came: ${what}`);
}

const NONCE = "0123456789abcdef0123456789abcdef";

async function program(place: string) {
  const data = join(place, "data.json");
  await writeFile(data, JSON.stringify({ title: "Only here" }));
  const [said, ending]: [string[], AbortController] = [[], new AbortController()];
  const running = start(
    { command: ["/bin/cat", data], folder: place, everyMs: 50 },
    (text) => void said.push(text),
    ending.signal,
  );
  const end = async () => (ending.abort(), await running);
  cleanup.push(end);
  await until("the start", () => said.some((one) => one.startsWith("showing")));
  const link = await readFile(join(place, "link.txt"), "utf8");
  return { said, end, url: new URL(link), room: fromHash(new URL(link).hash)! };
}

const folder = async () => {
  const place = await mkdtemp(join(tmpdir(), "agent-canvas-local-"));
  cleanup.push(() => rm(place, { recursive: true }));
  return place;
};

/** Another program than a browser can say whatever it wants about where it comes from. */
function connect(url: URL, headers: Record<string, string> = { origin: url.origin }) {
  const socket = new WebSocket(`ws://${url.host}/room`, { headers } as never);
  cleanup.push(() => socket.close());
  const got: Record<string, unknown>[] = [];
  let code: number | undefined;
  socket.onmessage = ({ data }) => void got.push(JSON.parse(String(data)));
  socket.onclose = (event) => void (code = event.code);
  const opened = new Promise<boolean>((done) => {
    socket.onopen = () => done(true);
    socket.onerror = () => done(false);
  });
  const send = (frame: object) => socket.send(JSON.stringify(frame));
  return { got, opened, send, closed: () => code };
}

test("the program serves its page, and shows it only to whoever has the link", async () => {
  const place = await folder();
  const { said, url, room } = await program(place);
  expect(said).toContainEqual(expect.stringContaining("on this computer only"));
  expect(url.hostname).toBe("127.0.0.1");
  expect((await stat(join(place, "link.txt"))).mode & 0o777).toBe(0o600);

  const page = await fetch(url.origin);
  expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  expect(await page.text()).not.toContain(room.code);
  for (const name of ["app.js", "style.css", "licenses.txt"])
    expect((await fetch(`${url.origin}/${name}`)).status).toBe(200);
  for (const name of ["link.txt", "../link.txt", "room.json", "toString"])
    expect((await fetch(`${url.origin}/${name}`)).status).toBe(404);
  // A name elsewhere that leads to this address.
  const other = await fetch(url.origin, { headers: { host: "example.com" } });
  expect(other.status).toBe(404);

  const right = connect(url);
  expect(await right.opened).toBe(true);
  right.send({ v: 1, type: "local.join", page: "pg-1", code: room.code });
  await until("the welcome", () => right.got.length === 1);
  expect(right.got[0]).toEqual({ v: 1, type: "local.joined" });
  right.send({ v: 1, type: "live.hello", nonce: NONCE });
  await until("the view", () => right.got.length > 1);
  const body = (await open(await publicKey(room.key), NONCE, 0, right.got.at(-1)!)) as Extract<
    Body,
    { type: "show" }
  >;
  expect(body.review.title).toContain("Only here");
});

test("a page from elsewhere, a wrong code and nonsense get nothing", async () => {
  const { url, room } = await program(await folder());
  for (const headers of [{ origin: "https://example.com" }, { origin: "null" }, {}])
    expect(await connect(url, headers as Record<string, string>).opened).toBe(false);

  const wrong = connect(url);
  await wrong.opened;
  wrong.send({ v: 1, type: "local.join", page: "pg-2", code: `${room.code.slice(0, -1)}x` });
  await until("the end of it", () => wrong.closed() !== undefined);
  expect(wrong.closed()).toBe(WRONG_CODE);
  expect(wrong.got).toEqual([]);

  const early = connect(url);
  await early.opened;
  early.send({ v: 1, type: "live.hello", nonce: NONCE });
  await until("the end of that", () => early.closed() !== undefined);
  expect(early.got).toEqual([]);
});

test("after a restart the link is the same, also if somebody else has taken its port for a time", async () => {
  const place = await folder();
  const first = await program(place);
  await first.end();
  const second = await program(place);
  expect(second.url.href).toBe(first.url.href);
  await second.end();
  const taken = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(first.url.port),
    fetch: () => new Response("somebody else"),
  });
  cleanup.push(() => taken.stop(true));
  const third = await program(place);
  expect(third.url.port).not.toBe(first.url.port);
  expect(third.url.hash).toBe(first.url.hash);
});
