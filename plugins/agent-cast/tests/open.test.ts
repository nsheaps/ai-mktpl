import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stop } from "../src/commands.ts";
import type { Device } from "../src/devices.ts";
import { type Line, open, type OpenWorld, whatToOpen } from "../src/open.ts";
import { BEFORE } from "../src/state.ts";
import { Memory } from "../src/shown.ts";
import { StandIn } from "./stand-in.ts";

const APP = "ABCD1234";
const PAGE = { url: new URL("http://127.0.0.1:49152/") };

let folder: string;
let device: StandIn;
let devices: Device[];
let said: Line[];
let input: ReturnType<typeof lines>;
let world: OpenWorld;

/** Lines that a test writes one by one. */
function lines() {
  const waiting: string[] = [];
  let ended = false;
  let wake = () => {};
  return {
    write: (line: string) => (waiting.push(line), wake()),
    end: () => ((ended = true), wake()),
    async *read() {
      while (!ended || waiting.length > 0) {
        if (waiting.length > 0) yield waiting.shift()!;
        else await new Promise<void>((next) => (wake = next));
      }
    },
  };
}

async function start(behaviour: Parameters<typeof StandIn.start>[0] = {}): Promise<void> {
  await device?.end();
  device = await StandIn.start(behaviour);
  devices = [device.device];
  chrome({});
}

const log = () => join(folder, "log");
type Tab = {
  finds?: number | false;
  twice?: boolean;
  closes?: "mirrors" | "searches";
  keeps?: boolean;
  slow?: number;
};
function chrome(behaviour: Tab): void {
  const { port, name } = device.device;
  process.env.STAND_IN_TAB = JSON.stringify({ port, name, log: log(), ...behaviour });
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "agent-cast-test-"));
  said = [];
  input = lines();
  world = {
    find: async () => devices,
    picture: () => Promise.reject(new Error("No picture here")),
    memory: new Memory(join(folder, "state")),
    answerMs: 1000,
    fetchMs: 300,
    lookMs: 20,
    awayMs: 300,
    tell: () => {},
    signal: new AbortController().signal,
    lines: () => input.read(),
    say: (line) => said.push(line),
    chrome: () => join(import.meta.dir, "stand-in-tab.ts"),
    findMs: 2000,
  };
  await start();
});
afterEach(async () => {
  input.end();
  delete process.env.STAND_IN_TAB;
  await device.end();
  await rm(folder, { recursive: true });
});

async function until(what: () => unknown): Promise<void> {
  for (let tries = 0; tries < 200 && !what(); tries++) await Bun.sleep(20);
  expect(what()).toBeTruthy();
}
const opened = () => until(() => said.some(({ type }) => type === "opened"));

test("a receiver of our own: messages both ways, and it ends with the input", async () => {
  const running = open(world, "Example TV", { app: APP });
  await opened();
  expect(device.app?.appId).toBe(APP);
  input.write('{"type":"canvas.room","code":"example"}');
  await until(() => device.heard.length);
  expect(device.heard).toEqual(['{"type":"canvas.room","code":"example"}']);
  device.sayFromPage({ type: "canvas.chosen", number: 12 });
  await until(() => said.length === 2);
  expect(said[1]).toEqual({ type: "message", data: { type: "canvas.chosen", number: 12 } });
  input.end();
  expect(await running).toStartWith('Ended on "Example TV". It now says: ');
  expect(device.app).toBeUndefined();
  expect(device.changes).toEqual(["LAUNCH", "STOP"]);
});

test("a busy device, or one on another input, is left alone", async () => {
  device.runs("EXAMPLE1", "Example Video");
  await expect(open(world, "Example TV", { app: APP })).rejects.toThrow("busy with Example Video");
  await expect(open(world, "Example TV", PAGE)).rejects.toThrow("busy with Example Video");
  expect(device.changes).toEqual([]);
  await start({ about: { isActiveInput: false } });
  await expect(open(world, "Example TV", { app: APP })).rejects.toThrow("--nobody-watching");
  expect(device.changes).toEqual([]);
  expect(await Bun.file(log()).exists()).toBe(false); // Chrome never started.
});

test("with the user's word it goes on, but not over a Cast app", async () => {
  for (const what of [{ app: APP }, PAGE]) {
    await start({ about: { isActiveInput: false } });
    said = [];
    input = lines();
    const running = open(world, "Example TV", what, { nobodyWatching: true });
    await opened();
    expect(said[0]).toEqual({ type: "opened", before: BEFORE });
    input.end();
    expect(await running).toStartWith('Ended on "Example TV". It now says: ');
  }
  const before = device.changes.length;
  device.runs("EXAMPLE1", "Example Video");
  await expect(open(world, "Example TV", PAGE, { nobodyWatching: true })).rejects.toThrow(
    "busy with Example Video",
  );
  expect(device.changes).toHaveLength(before);
});

test("somebody else's app that has taken over isn't ended", async () => {
  const running = open(world, "Example TV", { app: APP });
  await opened();
  device.runs("EXAMPLE1", "Example Video");
  device.sayStatus();
  await running;
  expect(said.at(-1)).toEqual({ type: "closed", why: 'The page on "Example TV" was closed.' });
  expect(device.app?.appId).toBe("EXAMPLE1");
  expect(device.changes).toEqual(["LAUNCH"]);
});

test("a receiver that the device doesn't know is said plainly", async () => {
  await start({ launches: false });
  await expect(open(world, "Example TV", { app: APP })).rejects.toThrow("registered with Google");
});

test("stop ends a receiver that was left over", async () => {
  device.runs(APP, "Agent Canvas");
  await world.memory.set("stand-in", { sessionId: "theirs", appId: APP });
  expect(await stop(world, "Example TV")).toStartWith('Stopped on "Example TV". It now says: ');
  expect(device.app).toBeUndefined();
});

test("mirrors a page of this Mac, and nothing is left of it", async () => {
  const running = open(world, "Example TV", PAGE);
  await opened();
  expect(device.app?.appId).toBe("0F5096E8");
  input.end();
  expect(await running).toStartWith('Ended on "Example TV". It now says: ');
  expect(device.app).toBeUndefined();
  const started = await Bun.file(log()).text();
  const profile = /--user-data-dir=(\S+)/.exec(started)![1]!;
  expect(started).toContain(`--app=${PAGE.url.href}`);
  await expect(readdir(profile)).rejects.toThrow();
});

test("a closed Chrome window is noticed", async () => {
  chrome({ closes: "mirrors" });
  await open(world, "Example TV", PAGE);
  expect(said.at(-1)).toEqual({ type: "closed", why: "Its Chrome window was closed." });
});

test("a Chrome window closed during the search isn't blamed on macOS", async () => {
  chrome({ closes: "searches" });
  await expect(open(world, "Example TV", PAGE)).rejects.toThrow("Its Chrome window was closed.");
  expect(device.changes).toEqual([]);
});

test("the app that the user knew of is replaced, and no other", async () => {
  for (const what of [{ app: APP }, PAGE])
    for (const [displayName, replace] of [
      ["Example Video", "example video"],
      ["", "EXAMPLE1"], // It has no name.
    ] as const) {
      await start();
      device.runs("EXAMPLE1", displayName);
      await expect(open(world, "Example TV", what, { replace: "Other" })).rejects.toThrow(
        `--replace "${displayName || "EXAMPLE1"}"`,
      );
      expect(device.changes).toEqual([]);
      said = [];
      input = lines();
      const running = open(world, "Example TV", what, { replace });
      await opened();
      expect(device.app?.appId).not.toBe("EXAMPLE1");
      input.end();
      expect(await running).toStartWith('Ended on "Example TV". It now says: ');
      expect(device.app).toBeUndefined();
    }
}, 20_000);

test("another app that begins during the search stops it, whatever the user knew of", async () => {
  chrome({ finds: 500 });
  device.runs("EXAMPLE1", "Example Video");
  const running = open(world, "Example TV", PAGE, { replace: "Example Video" });
  running.catch(() => {});
  await searching();
  device.runs("EXAMPLE2", "Some Film");
  await expect(running).rejects.toThrow("busy with Some Film");
  expect(device.changes).toEqual([]);
});

test("--replace isn't the word for what may be watched beside that app", async () => {
  await start({ about: { isActiveInput: false } });
  device.runs("EXAMPLE1", "Example Video");
  for (const what of [{ app: APP }, PAGE])
    await expect(open(world, "Example TV", what, { replace: "Example Video" })).rejects.toThrow(
      "--nobody-watching",
    );
  expect(device.changes).toEqual([]);
});

test("the replaced app isn't taken for ours when Chrome begins late", async () => {
  for (const anew of [false, true]) {
    await start();
    chrome({ finds: 500, slow: 400, keeps: true });
    await rm(log(), { force: true });
    device.runs("EXAMPLE1", "Example Video");
    said = [];
    input = lines();
    const running = open(world, "Example TV", PAGE, { replace: "Example Video" });
    running.catch(() => {});
    await searching();
    // Somebody starts the same app again: it still is the one that the user knew of.
    if (anew) device.runs("EXAMPLE1", "Example Video", { sessionId: "theirs-2" });
    await opened();
    await until(() => device.app?.sessionId === "ours-1");
    input.end();
    // Ours is still there, so "Ended" would be wrong.
    await expect(running).rejects.toThrow("may still show something");
  }
}, 40_000);

const searching = async () => {
  for (let tries = 0; tries < 200; tries++) {
    if ((await Bun.file(log()).exists()) && (await Bun.file(log()).text()).includes("Cast.enable"))
      return;
    await Bun.sleep(20);
  }
  throw new Error("Chrome never searched");
};

test("somebody who starts something during the search isn't disturbed", async () => {
  chrome({ finds: 500 });
  const running = open(world, "Example TV", PAGE, { nobodyWatching: true });
  running.catch(() => {});
  await searching();
  device.runs("EXAMPLE1", "Example Video");
  await expect(running).rejects.toThrow("busy with Example Video");
  expect(device.changes).toEqual([]);
});

test("ending it during the search touches no device", async () => {
  chrome({ finds: false });
  const running = open(world, "Example TV", PAGE);
  running.catch(() => {});
  await searching();
  input.end();
  await expect(running).rejects.toMatchObject({ exit: 2 });
  expect(device.changes).toEqual([]);
});

test("two devices of one name are refused, also when the address is clear", async () => {
  devices = [device.device, { ...device.device, id: "other", address: "192.0.2.1" }];
  await expect(open(world, "127.0.0.1", PAGE)).rejects.toThrow("Two devices are called");
});

test("a device that goes on showing it is said plainly", async () => {
  chrome({ keeps: true });
  const running = open(world, "Example TV", PAGE);
  running.catch(() => {});
  await opened();
  input.end();
  await expect(running).rejects.toThrow("may still show something");
}, 20_000);

test("a device that Chrome doesn't find, or finds twice, gets nothing", async () => {
  world.findMs = 100;
  chrome({ finds: false });
  await expect(open(world, "Example TV", PAGE)).rejects.toThrow("Chrome doesn't find");
  chrome({ twice: true });
  world.findMs = 2000;
  // If it were shown after all, it would go on until somebody ends it, and this test with it.
  const { end } = input;
  const late = setTimeout(end, 4000);
  await expect(open(world, "Example TV", PAGE)).rejects.toThrow("Chrome finds 2 devices");
  clearTimeout(late);
  expect(device.changes).not.toContain("LAUNCH");
});

test("only a receiver's ID or a page of this Mac", () => {
  const signIn = "127.0.0.1:49152"; // Looks like this Mac, but is a name and password for another host.
  expect(whatToOpen("abcd1234", undefined)).toEqual({ app: APP });
  expect(whatToOpen(undefined, "http://127.0.0.1:49152/")).toEqual(PAGE);
  for (const address of [
    "https://example.com/",
    "http://127.0.0.1:49152/?code=x",
    "http://127.0.0.1:49152/#x",
    "http://127.0.0.1/",
    `http://${signIn}@example.com/`,
    "file:///etc/hosts",
  ])
    expect(() => whatToOpen(undefined, address)).toThrow("Nothing was done");
  expect(() => whatToOpen("abc", undefined)).toThrow("8 letters and digits");
  expect(() => whatToOpen(APP, "http://127.0.0.1:49152/")).toThrow("Nothing was done");
  expect(() => whatToOpen(undefined, undefined)).toThrow("Nothing was done");
});
