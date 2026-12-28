import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { findChrome } from "./chrome.ts";
import { hoursFrom, list, show, stop, type World } from "./commands.ts";
import { askDnsSd, findDevices } from "./devices.ts";
import { open, type OpenWorld, whatToOpen } from "./open.ts";
import { pictureFrom } from "./picture.ts";
import { Plain } from "./plain.ts";
import { Memory } from "./shown.ts";
import { minutesFrom, wait } from "./wait.ts";

const USAGE = `Usage:
  agent-cast list
  agent-cast wait --on <device> [--minutes <1 to 120>]
  agent-cast show --on <device> [--nobody-watching] [--replace <app>] [--hours <1 to 168>] <picture file or address of a page>
  agent-cast stop --on <device>
  agent-cast open --on <device> [--nobody-watching] [--replace <app>] --app <receiver id>
  agent-cast open --on <device> [--nobody-watching] [--replace <app>] http://127.0.0.1:<port>/

<device> is a whole name or address from "list". "open" is for programs such as Agent Canvas:
it goes on until its input ends, and speaks in lines of JSON.

"show" goes on until the picture is gone, "stop" ends it, or 12 hours are over (--hours).

"list" and "wait" say what each TV is doing. Tell the user that together with its name. If they then
ask for something on that TV, that is their word: don't ask again.
Add --nobody-watching, whatever the TV said and whether or not they had heard of it. Add --replace
with the app's name if you told them of a running one. Any other app is left alone.`;

function untilInterrupted(): AbortSignal {
  const ending = new AbortController();
  // Once: a second Ctrl-C ends the process at once.
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(name, () => ending.abort());
  return ending.signal;
}

const real = (whole = untilInterrupted()): World => ({
  async find(signal = whole) {
    const devices = await findDevices(askDnsSd, signal);
    if (signal.aborted) throw new Plain("Interrupted. Nothing was done.");
    return devices;
  },
  picture: pictureFrom,
  memory: new Memory(),
  answerMs: 10_000,
  fetchMs: 20_000,
  lookMs: 5000,
  awayMs: 5 * 60_000,
  tell: (text) => console.log(text),
  signal: whole,
});

const realForOpen = (world: World): OpenWorld => ({
  ...world,
  lines: () => createInterface({ input: process.stdin }),
  say: (line) => console.log(JSON.stringify(line)),
  chrome: findChrome,
  findMs: 20_000,
});

export async function run(args: string[], world: World): Promise<string> {
  const options = {
    on: { type: "string" },
    replace: { type: "string" },
    app: { type: "string" },
    minutes: { type: "string" },
    hours: { type: "string" },
    "nobody-watching": { type: "boolean" },
  } as const;
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true });
  } catch {
    throw new Plain(USAGE, 2);
  }
  const { on, replace, app, minutes, hours } = parsed.values;
  const nobodyWatching = parsed.values["nobody-watching"];
  const [command, what, ...more] = parsed.positionals;
  if (replace?.trim() === "") throw new Plain(USAGE, 2);
  if (hours !== undefined && command !== "show") throw new Plain(USAGE, 2);
  if (nobodyWatching && command !== "show" && command !== "open") throw new Plain(USAGE, 2);
  if (command === "wait" && on?.trim() && !what && !replace && app === undefined)
    return wait(world, on, minutesFrom(minutes));
  if (minutes !== undefined) throw new Plain(USAGE, 2);
  if (command === "open" && on?.trim() && more.length === 0) {
    const all = realForOpen(world);
    // The last line, too, is for the other program.
    all.say({
      type: "closed",
      end: true,
      why: await open(all, on, whatToOpen(app, what), { nobodyWatching, replace }),
    });
    return "";
  }
  if (app !== undefined) throw new Plain(USAGE, 2);
  if (command === "list" && !what && on === undefined && !replace) return list(world);
  if (command !== "show" && command !== "stop") throw new Plain(USAGE, 2);
  if (!on?.trim())
    throw new Plain(`Name the device with --on. "list" shows the names. Nothing was done.`, 2);
  if (command === "stop" && !what && !replace) return stop(world, on);
  if (command === "show" && what && more.length === 0)
    return show(world, what, on, { replace, nobodyWatching, hours: hoursFrom(hours) });
  throw new Plain(USAGE, 2);
}

/** Returns the exit code: 0 done, 1 it didn't work, 2 refused. */
export async function main(args: string[]): Promise<number> {
  try {
    const said = await run(args, real());
    if (said) console.log(said);
    return 0;
  } catch (error) {
    // Anything unexpected could repeat an address, so only its kind is said.
    const plain = error instanceof Plain;
    console.error(plain ? error.message : `Unexpected: ${(error as Error)?.name ?? "error"}`);
    return plain ? error.exit : 1;
  }
}
