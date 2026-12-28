import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saysNow, show as showFor, type World } from "../src/commands.ts";
import { Connection, RECEIVER } from "../src/connection.ts";
import type { Device } from "../src/devices.ts";
import { run } from "../src/main.ts";
import { pictureFrom } from "../src/picture.ts";
import { Memory } from "../src/shown.ts";
import { BEFORE } from "../src/state.ts";
import { StandIn } from "./stand-in.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const SHOWN =
  'Shown on "Example TV", as it says itself. Only somebody who looks at it can tell whether it can be seen.';

const STOPPED =
  'Stopped on "Example TV". It now says: nothing running, but it doesn\'t say whether something else is showing.';

let folder: string;
let file: string;
let world: World;
let ending: AbortController;
let devices: Device[];
const running: StandIn[] = [];
const shows: Promise<string>[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "agent-cast-test-"));
  file = join(folder, "picture.png");
  await Bun.write(file, PNG);
  devices = [];
  ending = new AbortController();
  world = {
    find: async () => devices,
    picture: pictureFrom,
    memory: new Memory(join(folder, "state")),
    answerMs: 1000,
    fetchMs: 300,
    lookMs: 20,
    awayMs: 300,
    tell: () => {},
    signal: ending.signal,
  };
});

afterEach(async () => {
  ending.abort();
  await Promise.allSettled(shows.splice(0));
  await Promise.all(running.splice(0).map((device) => device.end()));
  await rm(folder, { recursive: true });
});

async function standIn(...behaviour: Parameters<typeof StandIn.start>): Promise<StandIn> {
  const device = await StandIn.start(...behaviour);
  running.push(device);
  devices = [device.device];
  return device;
}

/** What it says once the picture is up. It then goes on, as the real one, until the test ends. */
function shown(args: string[]): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const going = run(args, { ...world, tell: resolve });
  going.then((text) => reject(new Error(`Never up: ${text}`)), reject);
  shows.push(going);
  return promise;
}
const show = (...more: string[]) => shown(["show", "--on", "Example TV", ...more, file]);
const stop = () => run(["stop", "--on", "Example TV"], world);

test("list names every device with its kind and address, and says when there are none", async () => {
  expect(await run(["list"], world)).toBe("No Cast devices found.");
  const { device, changes } = await standIn();
  // Only screens are asked.
  devices = [device, { ...device, name: "Kitchen", kind: "speaker", address: "192.0.2.2" }];
  expect((await run(["list"], world)).split("\n")).toEqual([
    "NAME        KIND     MODEL    ADDRESS    SAYS",
    "Example TV  screen   Example  127.0.0.1  nothing running, but it doesn't say whether something else is showing",
    "Kitchen     speaker  Example  192.0.2.2",
  ]);
  expect(changes).toEqual([]);
});

test("list says at once what may speak against showing something", async () => {
  const says = async () => (await run(["list"], world)).split("127.0.0.1  ")[1];
  const device = await standIn({ about: { isActiveInput: true } });
  expect(await says()).toBe("showing its Cast screen, nothing running");
  device.behaviour.about = { isActiveInput: false };
  expect(await says()).toContain("somebody may be watching something else");
  device.runs("EXAMPLE1", "Example Video");
  expect(await says()).toStartWith("busy with Example Video, and not showing");
  device.behaviour.silent = true;
  expect(await says()).toBe("doesn't say what it is doing, may be asleep");
});

test("show puts the picture on the device, stop ends it", async () => {
  const device = await standIn();
  expect(await show()).toBe(SHOWN);
  expect(device.app?.appId).toBe(RECEIVER);
  expect(device.fetched).toMatchObject({ status: 200, type: "image/png" });
  expect(Buffer.from(device.fetched!.bytes).equals(PNG)).toBe(true);
  expect(device.pongs).toBeGreaterThan(0);
  expect((await stat(join(folder, "state/shown.json"))).mode & 0o777).toBe(0o600);

  expect(await stop()).toBe(STOPPED);
  expect(device.app).toBeUndefined();
  expect(await stop()).toContain("Nothing was done");
  expect(device.changes).toEqual(["LAUNCH", "LOAD", "STOP"]);
});

test("a second picture takes the place of our first without a switch", async () => {
  const device = await standIn();
  await show();
  expect(await show()).toBe(SHOWN);
  await stop();
  expect(device.app).toBeUndefined();
});

test("show without a device, or with a name that fits none or two, does nothing", async () => {
  const device = await standIn();
  await expect(run(["show", file], world)).rejects.toThrow("Name the device with --on");
  await expect(run(["stop"], world)).rejects.toThrow("Name the device with --on");
  await expect(run(["show", "--on", "Example", file], world)).rejects.toThrow(
    "No Cast device has the name",
  );
  devices = [device.device, { ...device.device, id: "other", address: "192.0.2.9" }];
  await expect(show()).rejects.toThrow("fits 2 devices");
  // The address still says which one.
  expect(await shown(["show", "--on", "127.0.0.1", file])).toStartWith("Shown");
  expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
});

test("a speaker has no screen, and show says so", async () => {
  const device = await standIn();
  for (const [kind, words] of [
    ["speaker", "is a speaker and has no screen"],
    ["speaker group", "is a speaker group and has no screen"],
    ["unknown", "doesn't say whether it has a screen"],
  ] as const) {
    devices = [{ ...device.device, kind }];
    await expect(show()).rejects.toThrow(words);
  }
  expect(device.changes).toEqual([]);
});

test("a busy device is left alone, unless the user knew of just this app", async () => {
  const device = await standIn();
  device.runs("EXAMPLE1", "Some Film");
  await expect(show()).rejects.toThrow("is busy with Some Film. Nothing was done.");
  await Bun.sleep(100);
  expect(device.changes).toEqual([]);
  for (const other of ["Other Film", "Some", ""])
    await expect(show("--replace", other)).rejects.toMatchObject({ exit: 2 });
  expect(await show("--replace", "some film")).toBe(`${SHOWN} This ended Some Film.`);
});

test("show says so if it ended something that began after the check", async () => {
  await standIn({ between: "Some Film" });
  expect(await show()).toBe(`${SHOWN} This ended Some Film.`);
});

test("if it isn't certain that nobody uses the TV, show needs the user's word", async () => {
  for (const about of [{ isActiveInput: false }, { isStandBy: true }]) {
    const device = await standIn({ about });
    await expect(show()).rejects.toThrow("somebody may be watching something else");
    expect(device.changes).toEqual([]);
    expect(await show("--nobody-watching")).toBe(`${SHOWN} ${BEFORE}`);
  }
  await standIn({ about: { isActiveInput: true, isStandBy: false } });
  expect(await show()).toBe(SHOWN);
});

test("that word doesn't count for a running Cast app", async () => {
  const device = await standIn({ about: { isActiveInput: false } });
  device.runs("EXAMPLE1", "Some Film");
  await expect(show("--nobody-watching")).rejects.toThrow("busy with Some Film");
  expect(device.changes).toEqual([]);
});

test("the same holds while our own picture is still there", async () => {
  const device = await standIn();
  await show();
  for (const about of [{ isActiveInput: false }, { isStandBy: true }]) {
    device.behaviour.about = about;
    await expect(show()).rejects.toThrow("somebody may be watching something else");
  }
  expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
  expect(await stop()).toContain("It now says: not showing its Cast screen");
});

test("a device that refuses to answer: show starts nothing, stop forgets nothing", async () => {
  const device = await standIn();
  device.behaviour.refuses = "device";
  await expect(show()).rejects.toThrow("doesn't say what it is running");
  expect(device.changes).toEqual([]);
  device.behaviour.refuses = undefined;
  await show();
  for (const refuses of ["device", "media"] as const) {
    device.behaviour.refuses = refuses;
    await expect(stop()).rejects.toThrow("doesn't say what it is");
  }
  device.behaviour.refuses = undefined;
  expect(await stop()).toBe(STOPPED);
});

test("interrupted while the device reads the picture, show doesn't wait for the rest", async () => {
  const device = await standIn({ stalls: true });
  world.fetchMs = 5000;
  await Bun.write(file, Buffer.concat([PNG, Buffer.alloc(15_000_000)]));
  const showing = show();
  void showing.catch(() => {});
  while (!device.changes.includes("LOAD")) await Bun.sleep(10);
  await Bun.sleep(200);
  const begun = Date.now();
  ending.abort();
  await expect(showing).rejects.toThrow("Interrupted");
  expect(Date.now() - begun).toBeLessThan(2000);
  expect(device.app).toBeUndefined();
});

test("an idle screen doesn't count as busy", async () => {
  const device = await standIn();
  device.runs("EXAMPLE2", "Clock", { isIdleScreen: true });
  expect(await show()).toBe(SHOWN);
});

test("stop leaves alone what somebody else has started since", async () => {
  const device = await standIn();
  await show();
  device.runs("EXAMPLE1", "Some Film");
  expect(await stop()).toContain("now runs something else. It was left alone.");
  expect(device.app?.displayName).toBe("Some Film");
  expect(device.changes).not.toContain("STOP");
});

test("stop leaves alone what somebody else has loaded into the same session", async () => {
  const device = await standIn();
  await show();
  device.media = "http://192.0.2.5/song.mp3";
  expect(await stop()).toContain("It was left alone.");
  expect(device.changes).not.toContain("STOP");
});

test("stop does nothing if the device is idle again or was never used from here", async () => {
  const device = await standIn();
  device.runs(RECEIVER, "Default Media Receiver");
  expect(await stop()).toContain("was started from here. Nothing was done.");
  device.app = undefined;
  await show();
  device.app = undefined;
  expect(await stop()).toBe('"Example TV" no longer shows it.');
  expect(device.changes).not.toContain("STOP");
});

test("stop leaves alone a newer session with nothing in it yet", async () => {
  const device = await standIn();
  await show();
  device.runs(RECEIVER, "Default Media Receiver", { sessionId: "theirs" });
  device.media = undefined;
  expect(await stop()).toContain("It was left alone.");
  expect(device.changes).not.toContain("STOP");
});

test("a receiver that somebody else has just started is left alone", async () => {
  const film = "http://192.0.2.5/film.mp4";
  const device = await standIn({ joins: film });
  await expect(show()).rejects.toThrow("has begun to show something else. It was left alone.");
  expect(device.changes).toEqual(["LAUNCH"]);
  expect(device.media).toBe(film);
});

test("so is one whose content has no address", async () => {
  const device = await standIn({ nameless: true });
  await expect(show()).rejects.toThrow("has begun to show something else. It was left alone.");
  expect(device.changes).toEqual(["LAUNCH"]);
});

test("a receiver that doesn't answer is still known to stop", async () => {
  const device = await standIn({ mute: true });
  world.answerMs = 200;
  await expect(show()).rejects.toThrow("doesn't answer");
  expect(device.app).toBeDefined();
  device.behaviour.mute = false;
  expect(await stop()).toBe(STOPPED);
  expect(device.app).toBeUndefined();
});

test("interrupted before it begins, show changes nothing, not even with the user's word", async () => {
  const device = await standIn();
  device.runs("EXAMPLE1", "Some Film");
  const { picture } = world;
  world.picture = async (...asked) => {
    ending.abort();
    return picture(...asked);
  };
  await expect(show("--replace", "Some Film")).rejects.toThrow("Interrupted");
  expect(device.app?.displayName).toBe("Some Film");
  expect(device.changes).toEqual([]);
});

test("interrupted while the receiver starts, show ends it without loading anything", async () => {
  const device = await standIn();
  const { set } = world.memory;
  world.memory.set = (...all) => {
    ending.abort();
    return set.apply(world.memory, all);
  };
  await expect(show()).rejects.toThrow("Interrupted");
  expect(device.changes).toEqual(["LAUNCH", "STOP"]);
});

test("cleaning up leaves alone what somebody else has loaded meanwhile", async () => {
  const film = "http://192.0.2.5/film.mp4";
  const device = await standIn({ fetches: false, overtakes: film });
  await expect(show()).rejects.toThrow("didn't fetch the picture");
  expect(device.media).toBe(film);
  expect(device.changes).not.toContain("STOP");
});

test("an interrupted show leaves nothing on the screen", async () => {
  const device = await standIn({ fetches: false });
  world.fetchMs = 5000;
  const showing = show();
  void showing.catch(() => {});
  while (!device.changes.includes("LOAD")) await Bun.sleep(10);
  ending.abort();
  await expect(showing).rejects.toThrow("Interrupted");
  expect(device.app).toBeUndefined();
});

test("the picture is served as long as it is shown, and the end is said", async () => {
  const device = await standIn();
  expect(await show()).toBe(SHOWN);
  expect(device.playerState).toBe("PAUSED"); // It has fetched it twice.
  const url = device.media!;
  expect((await fetch(url)).status).toBe(200);
  expect(await stop()).toBe(STOPPED);
  expect(await shows[0]).toBe('"Example TV" no longer shows the picture.');
  await expect(fetch(url)).rejects.toThrow();
});

test("Ctrl-C ends a picture that is up", async () => {
  const device = await standIn();
  await show();
  ending.abort();
  expect(await shows[0]).toBe('Ended on "Example TV".');
  expect(device.app).toBeUndefined();
});

test("a second picture replaces the first, and stop still knows it", async () => {
  const device = await standIn({ keeps: true });
  await show();
  await show();
  expect(await shows[0]).toBe('"Example TV" no longer shows the picture.');
  expect(await stop()).toBe(STOPPED);
  expect(device.app).toBeUndefined();
});

test("what somebody has loaded into our receiver since isn't ended", async () => {
  const device = await standIn();
  await show();
  device.media = "http://192.0.2.5/film.mp4";
  expect(await shows[0]).toBe('"Example TV" no longer shows the picture.');
  expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
});

test("a picture that the TV no longer names can still be ended, both ways", async () => {
  const nameless = async () => {
    const device = await standIn();
    await show();
    device.behaviour.nameless = true;
    await Bun.sleep(60);
    return device;
  };
  const first = await nameless();
  expect(await stop()).toBe(STOPPED);
  expect(await shows.at(-1)).toBe('"Example TV" no longer shows the picture.');
  expect(first.app).toBeUndefined();

  const second = await nameless();
  ending.abort();
  expect(await shows.at(-1)).toBe('Ended on "Example TV".');
  expect(second.app).toBeUndefined();
});

test("what the TV doesn't name in any way is left alone, and stays remembered", async () => {
  for (const cut of [false, true]) {
    const device = await standIn();
    await show();
    device.behaviour.nameless = device.behaviour.numberless = true;
    if (cut) device.cut();
    await Bun.sleep(100);
    await expect(stop()).rejects.toThrow("doesn't say what it is showing, so it was left alone");
    ending.abort();
    await expect(shows.at(-1)!).rejects.toThrow("The picture may still be there");
    expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
    // Once it says so again, stop ends it.
    device.behaviour.numberless = false;
    expect(await stop()).toBe(STOPPED);
    ending = new AbortController();
    world.signal = ending.signal;
  }
});

test("a film that nobody names, loaded between two looks, isn't ended", async () => {
  for (const seen of [false, true]) {
    const device = await standIn();
    await show();
    if (seen) {
      device.behaviour.loading = true;
      await Bun.sleep(60);
      device.behaviour.loading = undefined;
    }
    device.behaviour.nameless = true;
    device.filmed();
    expect(await shows.at(-1)).toBe('"Example TV" no longer shows the picture.');
    expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
  }
});

test("a show that gives up ends only what is certainly its own, and says which", async () => {
  world.awayMs = 0;
  const device = await standIn();
  await show();
  device.cut();
  await expect(shows.at(-1)!).rejects.toThrow("no longer answers. The picture was ended.");
  expect(device.changes).toEqual(["LAUNCH", "LOAD", "STOP"]);
  for (const what of [{ loading: true }, { nameless: true, numberless: true }] as const) {
    const other = await standIn();
    await show();
    Object.assign(other.behaviour, what);
    other.cut();
    await expect(shows.at(-1)!).rejects.toThrow("The picture may still be there");
    expect(other.changes).toEqual(["LAUNCH", "LOAD"]);
    expect(await world.memory.get("stand-in")).toBeDefined();
    await world.memory.set("stand-in", undefined);
  }
});

test("a Mac that has slept connects anew", async () => {
  const device = await standIn();
  world.awayMs = 60_000;
  await show();
  const now = Date.now;
  try {
    Date.now = () => now() + 6 * 60_000;
    device.cut();
    await Bun.sleep(150);
    ending.abort();
    expect(await shows[0]).toBe('Ended on "Example TV".');
  } finally {
    Date.now = now;
  }
});

test("sleep between two failures doesn't count either", async () => {
  const device = await standIn();
  world.awayMs = 60_000;
  world.answerMs = 50;
  await show();
  const now = Date.now;
  try {
    device.behaviour.silent = true;
    await Bun.sleep(150);
    Date.now = () => now() + 6 * 60_000;
    await Bun.sleep(150);
    device.behaviour.silent = false;
    await Bun.sleep(150);
    ending.abort();
    expect(await shows[0]).toBe('Ended on "Example TV".');
  } finally {
    Date.now = now;
  }
});

test("a connection that has broken off fails every later question at once", async () => {
  const device = await standIn();
  const connection = await Connection.open(device.device, 60_000);
  await connection.running();
  device.cut();
  await connection.over;
  await Bun.sleep(100); // Until the socket has said both that it failed and that it is closed.
  await expect(connection.running()).rejects.toThrow("broke off");
}, 2000);

test("what it says at the end is what became of the picture", async () => {
  const device = await standIn();
  await show();
  device.behaviour.nameless = device.behaviour.numberless = true;
  await Bun.sleep(60);
  // At a second try the device would name it, and the picture would end after all.
  const { memory } = world;
  const get = memory.get.bind(memory);
  let tries = 0;
  memory.get = (id) => {
    if (++tries === 2) device.behaviour.numberless = false;
    return get(id);
  };
  ending.abort();
  await expect(shows[0]!).rejects.toThrow("It isn't certain that it ended");
  // One try only, so nothing is ended after that was said.
  expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
});

test("stop doesn't forget what another show has begun in the meantime", async () => {
  const device = await standIn();
  await show();
  const second = { sessionId: "ours-2", url: "http://127.0.0.1:1/second" };
  const old = (await world.memory.get("stand-in"))!;
  await world.memory.set("stand-in", second);
  await world.memory.forget("stand-in", old);
  expect(await world.memory.get("stand-in")).toEqual(second);
  ending.abort();
  expect(await shows[0]).toBe('"Example TV" no longer shows the picture.');
  expect(device.changes).toEqual(["LAUNCH", "LOAD"]);
});

test("the first show doesn't end what a second one has just begun", async () => {
  const device = await standIn();
  await show();
  const url = "http://127.0.0.1:1/second";
  await world.memory.set("stand-in", { sessionId: device.app!.sessionId, url });
  device.media = undefined; // Before its picture is there.
  expect(await shows[0]).toBe('"Example TV" no longer shows the picture.');
  expect(device.changes).not.toContain("STOP");
  expect(await world.memory.get("stand-in")).toMatchObject({ url });
});

test("what somebody is just loading counts as busy and isn't ended", async () => {
  for (const loading of [true, "http://192.0.2.5/film.mp4"] as const) {
    const device = await standIn({ loading });
    device.runs(RECEIVER, "Default Media Receiver");
    await expect(show()).rejects.toThrow("busy with Default Media Receiver");
    // It began only after our look. Nothing of ours is there, so `stop` has nothing to end.
    device.app = undefined;
    await expect(show()).rejects.toThrow(/has begun to show something else\. It was left alone\.$/);
    expect(await world.memory.get("stand-in")).toBeUndefined();
    expect(device.changes).toEqual(["LAUNCH"]);
  }
  // In our own receiver, while our picture is up.
  const device = await standIn();
  await show();
  device.behaviour.loading = true;
  await Bun.sleep(60);
  ending.abort();
  await expect(shows.at(-1)!).rejects.toThrow("The picture may still be there");
  expect(device.changes).not.toContain("STOP");
  expect(await world.memory.get("stand-in")).toBeDefined();
});

test("a break in the connection ends neither the picture nor its serving", async () => {
  const device = await standIn();
  await show();
  device.cut();
  await Bun.sleep(100);
  expect((await fetch(device.media!)).status).toBe(200);
  ending.abort();
  expect(await shows[0]).toBe('Ended on "Example TV".');
  expect(device.app).toBeUndefined();
});

test("a device that stays away is given up, but not forgotten", async () => {
  const device = await standIn();
  world.answerMs = 50;
  await show();
  device.behaviour.silent = true;
  await expect(shows[0]!).rejects.toThrow("no longer answers. The picture may still be there");
  expect(await world.memory.get("stand-in")).toBeDefined();
});

test("the picture ends when its time is over", async () => {
  const device = await standIn();
  const said = await showFor(world, file, "Example TV", { ms: 300 });
  expect(said).toBe('12 hours are over. Ended on "Example TV".');
  expect(device.app).toBeUndefined();
  for (const hours of ["0", "169", "1.5", "x", ""])
    await expect(show("--hours", hours)).rejects.toMatchObject({ exit: 2 });
  await expect(run(["stop", "--on", "Example TV", "--hours", "1"], world)).rejects.toThrow("Usage");
});

test("after stop, what the TV says is passed on, also if it says nothing", async () => {
  const device = await standIn();
  await show();
  device.behaviour.about = { isActiveInput: false };
  expect(await stop()).toContain("It now says: not showing its Cast screen");
  world.answerMs = 100;
  device.behaviour.silent = true;
  expect(await saysNow(world, device.device)).toBe("It doesn't say what it is doing now.");
});

test("a device that fetches the picture and doesn't show it isn't called fine", async () => {
  const device = await standIn({ black: true });
  await expect(show()).rejects.toThrow("doesn't show it. It says: IDLE, ERROR.");
  await Promise.allSettled(shows);
  expect(device.changes).toEqual(["LAUNCH", "LOAD", "STOP"]);
});

test("a known picture in Google's own receiver is replaced, but no other session of it", async () => {
  const device = await standIn();
  device.runs(RECEIVER, "Default Media Receiver");
  device.media = "http://192.0.2.1/theirs";
  await expect(show()).rejects.toThrow("busy with Default Media Receiver");
  device.behaviour.keeps = true;
  expect(await show("--replace", "Default Media Receiver")).toContain("Shown on");
  await stop();
  device.behaviour.keeps = false;
  device.runs(RECEIVER, "Default Media Receiver");
  device.behaviour.joins = "http://192.0.2.1/another";
  await expect(show("--replace", "Default Media Receiver")).rejects.toThrow("begun to show");
});

test("--replace doesn't cover what may be watched beside that app", async () => {
  const device = await standIn({ about: { isActiveInput: false } });
  device.runs("EXAMPLE1", "Some Film");
  const said = await run(["list"], world);
  expect(said).toContain("busy with Some Film, and not showing its Cast screen");
  await expect(show("--replace", "Some Film")).rejects.toThrow("--nobody-watching");
  expect(await show("--replace", "Some Film", "--nobody-watching")).toContain("Shown on");
});

test("a picture that is fetched only in part doesn't count as shown", async () => {
  const device = await standIn({ stalls: true });
  await Bun.write(file, Buffer.concat([PNG, Buffer.alloc(15_000_000)]));
  await expect(show()).rejects.toThrow(
    "asked for the picture but doesn't show it. It says: nothing.",
  );
  expect(device.app).toBeUndefined();
});

test("what was typed is never repeated", async () => {
  await standIn();
  const link = "https://example.com/?code=EXAMPLE-one-two";
  for (const args of [
    ["stop", "--on", link],
    ["show", "--on", link, "Example TV"],
    ["show", "--on", "Example TV", link],
    ["show", "--on", "Example TV", "EXAMPLE.png"],
    [link],
    ["list", link],
    ["show", `--${link}`],
  ]) {
    const said = await run(args, world).catch((error: Error) => error.message);
    expect(said).not.toBe("");
    expect(said).not.toContain("EXAMPLE");
  }
});

test("the name of a running app can't change what the terminal shows", async () => {
  const device = await standIn();
  device.runs("EXAMPLE1", `Film\x1b[2J\u202e${"x".repeat(30_000)}`);
  const said = await show().catch((error: Error) => error.message);
  expect(said).toContain("busy with Film [2J x");
  expect(said).not.toMatch(/[\x1b\u202e]/);
  expect((said as string).length).toBeLessThan(200);
  // What may be typed into a shell is only plain text.
  device.runs("EXAMPLE1", 'Film" $(example) `x`');
  await expect(show()).rejects.toThrow('add --replace "EXAMPLE1".');
  expect(await show("--replace", "EXAMPLE1")).toContain("Shown on");
});

test("a device that is gone", async () => {
  const device = await standIn();
  await device.end();
  running.pop();
  await expect(show()).rejects.toThrow(`"Example TV" can't be reached. It may be asleep`);
});

test("a device that doesn't answer", async () => {
  await standIn({ silent: true });
  world.answerMs = 200;
  await expect(show()).rejects.toThrow(`"Example TV" doesn't answer.`);
});

test("a device that doesn't start the receiver", async () => {
  await standIn({ launches: false });
  await expect(show()).rejects.toThrow("didn't start Google's receiver");
});

test("what fails halfway is ended again, and nothing listens any more", async () => {
  for (const [behaviour, words] of [
    [{ loads: false }, "refused the picture"],
    [{ fetches: false }, "didn't fetch the picture from this Mac"],
  ] as const) {
    const device = await standIn(behaviour);
    await expect(show()).rejects.toThrow(words);
    expect(device.app).toBeUndefined();
    expect(device.changes).toEqual(["LAUNCH", "LOAD", "STOP"]);
    expect(await stop()).toContain("Nothing was done");
  }
});

test("anything but a picture file never reaches the device", async () => {
  const device = await standIn();
  const other = join(folder, "notes.png");
  await Bun.write(other, "not a picture");
  for (const what of ["https://example.com/?code=EXAMPLE", other, folder, "missing.png"])
    await expect(run(["show", "--on", "Example TV", what], world)).rejects.toThrow();
  expect(device.changes).toEqual([]);
});

test("anything else gets the usage", async () => {
  for (const args of [
    [],
    ["play"],
    ["list", "x"],
    ["show", "--on", "x"],
    ["list", "--loud"],
    ["stop", "--on", "x", "--nobody-watching"],
  ])
    await expect(run(args, world)).rejects.toThrow("Usage:");
});
