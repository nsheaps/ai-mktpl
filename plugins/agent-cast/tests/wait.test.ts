import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { World } from "../src/commands.ts";
import type { Device } from "../src/devices.ts";
import { run } from "../src/main.ts";
import { Memory } from "../src/shown.ts";
import { minutesFrom, wait } from "../src/wait.ts";
import { StandIn } from "./stand-in.ts";

const QUICK = { ms: 3000, pauseMs: 20 };

let world: World;
let ending: AbortController;
let looks: number;
/** What each look into the network finds; the last one stays. */
let found: Device[][];
const running: StandIn[] = [];

beforeEach(() => {
  looks = 0;
  found = [[]];
  ending = new AbortController();
  world = {
    find: async () => found[Math.min(looks++, found.length - 1)]!,
    picture: () => Promise.reject(new Error("No picture here")),
    memory: new Memory("/nowhere"),
    answerMs: 500,
    fetchMs: 300,
    lookMs: 20,
    awayMs: 300,
    tell: () => {},
    signal: ending.signal,
  };
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((device) => device.end()));
});

async function standIn(...behaviour: Parameters<typeof StandIn.start>): Promise<StandIn> {
  const device = await StandIn.start(...behaviour);
  running.push(device);
  return device;
}

test("it waits until the named device is there, and changes nothing on it", async () => {
  const { device, changes } = await standIn();
  const other = { ...device, id: "other", name: "Kitchen" };
  found = [[], [other], [other, device]];
  expect(await wait(world, "example tv", 1, QUICK)).toBe(
    // It tells neither its input nor standby.
    `"Example TV" answers. It says: nothing running, but it doesn't say whether something else is showing.`,
  );
  expect(looks).toBe(3);
  expect(changes).toEqual([]);
});

test("a busy device and one on another input answer, too, and that is said", async () => {
  const busy = await standIn();
  busy.runs("EXAMPLE1", "Example Video");
  found = [[busy.device]];
  expect(await wait(world, "Example TV", 1, QUICK)).toContain("It says: busy with Example Video.");
  found = [[(await standIn({ about: { isActiveInput: false } })).device]];
  expect(await wait(world, "Example TV", 1, QUICK)).toContain("somebody may be watching");
});

test("a device that is only listed but doesn't answer isn't there yet", async () => {
  const { device } = await standIn();
  const gone = await StandIn.start();
  const old = gone.device;
  await gone.end();
  found = [[old], [device]];
  expect(await wait(world, "Example TV", 1, QUICK)).toContain("answers");
  found = [[old]];
  await expect(wait(world, "Example TV", 1, { ms: 100, pauseMs: 20 })).rejects.toMatchObject({
    message: expect.stringContaining("didn't say what it is doing within 1 minute."),
    exit: 1,
  });
});

test("the time ends, and so does Ctrl-C", async () => {
  await expect(wait(world, "Example TV", 5, { ms: 100, pauseMs: 20 })).rejects.toThrow(
    "within 5 minutes",
  );
  const waiting = wait(world, "Example TV", 1, { ms: 60_000, pauseMs: 60_000 });
  setTimeout(() => ending.abort(), 50);
  await expect(waiting).rejects.toThrow("Interrupted");
});

test("neither waits for a look that is still running", async () => {
  world.find = () => new Promise(() => {}); // A search that never ends.
  await expect(wait(world, "Example TV", 1, { ms: 100, pauseMs: 20 })).rejects.toThrow("within");
  const { device } = await standIn({ silent: true });
  world = { ...world, find: async () => [device], answerMs: 60_000 };
  const waiting = wait(world, "Example TV", 1, QUICK);
  setTimeout(() => ending.abort(), 50);
  await expect(waiting).rejects.toThrow("Interrupted");
}, 2000);

test("a device that answers but refuses to say what it is doing isn't called silent", async () => {
  found = [[(await standIn({ refuses: "device" })).device]];
  await expect(wait(world, "Example TV", 1, { ms: 100, pauseMs: 20 })).rejects.toThrow(
    "didn't say what it is doing",
  );
});

test("two devices of one name end it at once", async () => {
  const { device } = await standIn();
  found = [[device, { ...device, id: "other" }]];
  await expect(wait(world, "Example TV", 1, QUICK)).rejects.toMatchObject({ exit: 2 });
  expect(looks).toBe(1);
});

test("the command, and only whole minutes up to two hours", async () => {
  found = [[(await standIn()).device]];
  expect(await run(["wait", "--on", "Example TV"], world)).toContain("nothing running");
  expect(minutesFrom(undefined)).toBe(10);
  expect(minutesFrom("120")).toBe(120);
  for (const text of ["0", "121", "1.5", "ten", "-1", ""])
    expect(() => minutesFrom(text)).toThrow("--minutes");
  for (const args of [
    ["wait"],
    ["wait", "--on", "Example TV", "more"],
    ["wait", "--on", "Example TV", "--replace", "x"],
    ["list", "--minutes", "5"],
    ["stop", "--on", "Example TV", "--minutes", "5"],
  ])
    await expect(run(args, world)).rejects.toMatchObject({ exit: 2 });
});

test("no search goes on after the command has ended", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agent-cast-test-"));
  // The only dns-sd that this command can find. It searches nothing and doesn't end by itself.
  const text = `#!/bin/sh\necho $$ > "${folder}/pid"\nexec /bin/sleep 30\n`;
  await writeFile(join(folder, "dns-sd"), text, { mode: 0o755 });
  const command = join(import.meta.dir, "../bin/agent-cast");
  const child = Bun.spawn([process.execPath, command, "wait", "--on", "Example TV"], {
    env: { ...process.env, PATH: folder },
    stdout: "ignore",
    stderr: "ignore",
  });
  // A new one each time: a Bun.file goes on saying what it once found.
  const pid = () =>
    Bun.file(join(folder, "pid"))
      .text()
      .catch(() => "");
  while (!(await pid()).trim()) await Bun.sleep(20);
  const search = Number(await pid());
  expect(() => process.kill(search, 0)).not.toThrow(); // It is running.
  child.kill("SIGTERM");
  expect(await child.exited).toBe(1);
  await Bun.sleep(200);
  expect(() => process.kill(search, 0)).toThrow();
  await rm(folder, { recursive: true });
}, 10_000);
