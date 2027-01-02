// The whole program without a browser, a device or the internet.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker } from "../agent-comms/link/test/broker";
import { type Options, show } from "../src/main.ts";
import { RunningFile } from "../src/running.ts";
import { Folder } from "./made-up.ts";

let folder: Folder;
let state: string;
let broker: ReturnType<typeof startBroker>;
let lines: string[];
let ending: AbortController;

beforeEach(async () => {
  folder = await Folder.make();
  state = await mkdtemp(join(tmpdir(), "agent-canvas-state-"));
  broker = startBroker();
  lines = [];
  ending = new AbortController();
});
afterEach(async () => {
  ending.abort();
  broker.stop();
  await folder.remove();
  await rm(state, { recursive: true });
});

const begin = (more: Partial<Options> = {}) =>
  show(
    {
      folder: folder.path,
      without: [],
      title: "Example",
      ways: { brokers: [broker.url], stun: [] },
      running: new RunningFile(state),
      ...more,
    },
    (line) => lines.push(line),
    ending.signal,
  );

async function said(part: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const line = lines.find((one) => one.includes(part));
    if (line) return line;
    await Bun.sleep(50);
  }
  throw new Error(`Never said "${part}": ${lines.join(" | ")}`);
}

const cast = { on: "Example TV", program: join(import.meta.dir, "stand-in-cast.ts") };

test("over Cast: the stages, what is shown and what was chosen reach the session", async () => {
  const running = begin({ ...cast, app: "ABCD1234" });
  expect(await said("stage code")).toBe("stage code after 1.2s");
  expect(await said("stage problem")).toBe("stage problem after 1.3s: two lines [31m");
  expect(await said("shown revision")).toBe("shown revision 1 at 1280x720, ratio 1, Chrome 120");
  expect(await said("chosen")).toBe("chosen #12");
  await said("stage page after 5.0s"); // The page has heard that the choice arrived.
  await folder.set(15, { subject: "#15: Repair the garden gate", status: "completed" });
  await said("shown revision 2");
  ending.abort();
  expect(await running).toBe(true);
  expect(lines.at(-1)).toBe(
    "Ended. Nothing is running here any more. It now says: showing its Cast screen, nothing running.",
  );
  expect(lines.join("\n")).not.toMatch(/9999|[0-9a-f]{32}|garden/);
});

test("stop ends everything and says so", async () => {
  const running = begin({ ...cast });
  await said("started for the device");
  expect(await new RunningFile(state).stop()).toBe(
    "Ended. Nothing is running here any more. It now says: showing its Cast screen, nothing running.",
  );
  expect(await running).toBe(true);
  expect(await new RunningFile(state).stop()).toBeUndefined();
});

test("stop works while it is still starting, and the device is never touched", async () => {
  let told: AbortSignal | undefined;
  // An installation that hangs.
  const install = (signal: AbortSignal) => ((told = signal), new Promise<string>(() => {}));
  const running = begin({ ...cast, install });
  await said("starting");
  expect(await new RunningFile(state).stop()).toBe("Ended. Nothing is running here any more.");
  expect(told!.aborted).toBe(true);
  expect(await running).toBe(true);
  expect(lines).toEqual(["starting", "Ended. Nothing is running here any more."]);
});

test("a page without a connection is reported, with how far it came", async () => {
  const running = begin({ ...cast, connectMs: 1500 });
  await said("started for the device");
  expect(await said("problem: no direct")).toBe(
    "problem: no direct connection after 2s, the page has said nothing at all",
  );
  ending.abort();
  await running;
});

test("the page on this Mac says how far it is before it is connected, and nothing else", async () => {
  const running = begin();
  const url = (await said("page at")).replace("page at ", "");
  const tell = (body: object, headers = { "x-agent-canvas": "1" } as Record<string, string>) =>
    fetch(`${url}stage`, { method: "POST", headers, body: JSON.stringify(body) });
  await tell({ v: 1, type: "canvas.stage", stage: "searching", ms: 2000 });
  expect(await said("stage searching")).toBe("stage searching after 2.0s");
  await tell({ v: 1, type: "canvas.chosen", number: 12 });
  expect((await tell({ v: 1, type: "canvas.stage", stage: "keys", ms: 1 }, {})).status).toBe(404);
  expect(lines).toHaveLength(3);
  ending.abort();
  await running;
});

test("a second canvas is refused and leaves the first alone", async () => {
  const running = begin();
  const url = (await said("page at")).replace("page at ", "");
  await expect(begin()).rejects.toThrow("running already");
  expect(lines).toHaveLength(2);
  expect((await fetch(url)).status).toBe(200);
  ending.abort();
  await running;
});

test("only the page itself gets the room's code", async () => {
  const running = begin();
  const url = (await said("page at")).replace("page at ", "");
  const page = { method: "POST", headers: { "x-agent-canvas": "1" } };
  expect(await (await fetch(`${url}room`, page)).json()).toHaveProperty("code");
  expect((await fetch(`${url}room`, { method: "POST" })).status).toBe(404);
  expect((await fetch(`${url}room`)).status).toBe(404);
  expect((await fetch(`${url}stop`, page)).status).toBe(404);
  // A name that somebody else leads to this Mac.
  const elsewhere = await new Promise<number>((done, failed) => {
    const headers = { ...page.headers, host: "example.com" };
    const asked = request(`${url}room`, { method: "POST", headers }, (answer) =>
      done(answer.resume().statusCode!),
    );
    asked.on("error", failed).end();
  });
  expect(elsewhere).toBe(404);
  ending.abort();
  await running;
});

test("the user's word for a TV goes on to Agent Cast, and only if it was given", async () => {
  const program = join(state, "asked.ts");
  await Bun.write(program, "process.exit(2);");
  const words = async (more: Partial<Options>) => {
    const spawn = spyOn(Bun, "spawn");
    await begin({ on: "Example TV", program, ...more });
    const [all] = spawn.mock.calls.at(-1)! as unknown as [string[]];
    spawn.mockRestore();
    return all.slice(5, -1); // Between the device and the page.
  };
  expect(await words({})).toEqual([]);
  expect(await words({ nobodyWatching: true, replace: "Some Film" })).toEqual([
    "--nobody-watching",
    "--replace",
    "Some Film",
  ]);
});
