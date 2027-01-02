import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Canvas } from "./canvas.ts";
import { type Cast, startCast } from "./cast.ts";
import type { Room } from "./messages.ts";
import { RunningFile } from "./running.ts";
import { serve } from "./server.ts";
import { linkWithPackages } from "../live/packages.ts";
import { macNames, preview } from "./preview.ts";
import { firstBoard, folderOf, follow } from "./tasks.ts";

const USAGE = `Usage:
  agent-canvas show --tasks <session id> [--without <number,number>] [--title <title>]
                    [--titles-of-new] [--fetch-packages] [--on <device> [--nobody-watching] [--replace <app>] [--app <receiver id>]]
  agent-canvas preview --tasks <session id> [--without <number,number>]
  agent-canvas stop

"preview" gives the titles of the first board as text, with a mark where one may hold a name, a
number or a code. It shows nothing anywhere.
"show" goes on until "stop" or Ctrl-C and prints what happens on the page, a line each.
Without --on it only says where the page is on this Mac. With --on Chrome mirrors it to that
Cast device, or, with --app, the device runs the page itself.
Only titles on the first board are shown. Of a task that is new, renamed or moves up later, the
page shows the number, unless you add --titles-of-new: nobody has seen yet what it says.
--fetch-packages: fetches two packages from npm if they aren't here. Only after the user's yes.
--nobody-watching: the user has asked for this TV. Without it, a TV that says it isn't showing
its Cast screen is refused. --replace: the Cast app that they knew is running there. Any other
one is left alone.`;

export type Options = {
  folder: string;
  without: number[];
  title: string;
  on?: string;
  app?: string;
  /** For tests: a meeting point on this Mac. */
  ways?: Omit<Room, "code">;
  /** For tests: a stand-in for Agent Cast. */
  program?: string;
  running?: RunningFile;
  /** Also the titles that nobody has read before the start. */
  titlesOfNew?: boolean;
  /** The user has asked for this TV, although it says that it isn't showing its Cast screen. */
  nobodyWatching?: boolean;
  /** The Cast app that they were told is running there. */
  replace?: string;
  /** So long after the page was opened before the session hears that it has no connection. */
  connectMs?: number;
  /** Gives the folder of the link with its packages. Runs first, while `stop` works already. */
  install?: (signal: AbortSignal) => Promise<string>;
};

export async function show(
  {
    folder,
    without,
    title,
    on,
    app,
    ways,
    program,
    running = new RunningFile(),
    titlesOfNew = false,
    nobodyWatching,
    replace,
    // A receiver changes over to Cast after 30 seconds. Until then nothing is wrong there.
    connectMs = app ? 40_000 : 20_000,
    install = (signal) => linkWithPackages(false, { signal }),
  }: Options,
  say: (text: string) => void,
  signal: AbortSignal,
): Promise<boolean> {
  const key = randomBytes(16).toString("hex");
  const asked = new AbortController();
  const over = Promise.withResolvers<string>();
  const ending = AbortSignal.any([signal, asked.signal]);
  const stopped = new Promise<void>((done) => {
    if (ending.aborted) done();
    else ending.addEventListener("abort", () => done(), { once: true });
  });
  let files: Record<string, string> = {};
  let canvas: Canvas | undefined;
  const server = serve({
    files: () => files,
    room: () => canvas?.room,
    stage: (message) => canvas?.heardFromHere(message),
    key,
    stop: () => {
      asked.abort();
      return over.promise;
    },
  });
  let unfollow = () => {};
  let cast: Cast | undefined;
  let code: number | undefined = 0;
  let last = "";
  let late: ReturnType<typeof setTimeout> | undefined;
  let ours = false;
  try {
    // First of all, so that `stop` finds it from the beginning.
    await running.set({ port: server.port, key });
    ours = true;
    say("starting");
    const link = await Promise.race([install(ending), stopped]);
    if (ending.aborted || !link) return true;
    const { build } = await import("../page/build.ts");
    const { Canvas } = await import("./canvas.ts");
    const { MacLink } = (await import(
      join(link, "mac/link.ts")
    )) as typeof import("../agent-comms/link/mac/link");
    files = await build(link);
    const room = (canvas = new Canvas(MacLink, title, say, ways));
    unfollow = await follow(folder, { without, titlesOfNew }, (tasks) => room.show(tasks));
    await room.open();
    if (ending.aborted) return true;
    if (on) {
      const opened = (before?: string) => {
        const how = app ? "as a receiver" : "by mirroring from Chrome";
        say(
          `started for the device ${how}; only somebody who looks at it can tell whether it can be seen`,
        );
        if (before) say(before);
        late = setTimeout(() => room.complain(connectMs), connectMs);
        if (app && cast) void room.connectCast(cast);
      };
      cast = startCast(
        on,
        app ? { app } : { url: server.url },
        {
          opened,
          message: (data) => room.heardOverCast(data),
          said: say,
          over: (text) => (last = text),
        },
        program,
        { nobodyWatching, replace },
      );
    } else say(`page at ${server.url}`);
    await Promise.race([stopped, cast?.ended ?? stopped]);
  } finally {
    clearTimeout(late);
    if (cast) code = await cast.close();
    unfollow();
    canvas?.close();
    if (ours) {
      await running.clear();
      // 2: the device was never touched, and Agent Cast has said why.
      const end =
        code === 0 || code === 2
          ? `Ended. Nothing is running here any more.${last && ` ${last}`}`
          : "Ended, but not cleanly: look whether the device still shows it.";
      say(end);
      over.resolve(end);
      await Bun.sleep(100); // For the answer to `stop`.
    }
    server.close();
  }
  return code === 0;
}

function numbers(text: string | undefined): number[] {
  if (text === undefined) return [];
  const all = text.split(",").map((one) => one.trim().replace(/^#/, ""));
  if (!all.every((one) => /^\d{1,6}$/.test(one)))
    throw new Error("--without takes numbers of tasks with commas between them. Nothing was done.");
  return all.map(Number);
}

const list = (name: string) => process.env[name]?.split(",").filter(Boolean);

type Preview = { preview: { folder: string; without: number[] } };

function optionsFrom(args: string[]): Options | Preview | "stop" | undefined {
  const text = { type: "string" } as const;
  const options = {
    tasks: text,
    without: text,
    title: text,
    on: text,
    app: text,
    "titles-of-new": { type: "boolean" },
    "nobody-watching": { type: "boolean" },
    replace: text,
    "fetch-packages": { type: "boolean" },
  } as const;
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true });
  } catch {
    return undefined;
  }
  const { tasks, without, title = "Tasks", on, app } = parsed.values;
  const [command, ...more] = parsed.positionals;
  if (more.length > 0) return undefined;
  if (command === "stop" && Object.keys(parsed.values).length === 0) return "stop";
  if (command === "preview" && tasks) {
    const others = Object.keys(parsed.values).filter((one) => one !== "tasks" && one !== "without");
    if (others.length > 0) return undefined;
    return { preview: { folder: folderOf(tasks), without: numbers(without) } };
  }
  if (command !== "show" || !tasks || on === "" || (app !== undefined && !on)) return undefined;
  const [brokers, stun] = [list("AGENT_COMMS_BROKERS"), list("AGENT_COMMS_STUN")];
  const ways = { ...(brokers && { brokers }), ...(stun && { stun }) };
  const titlesOfNew = parsed.values["titles-of-new"];
  const nobodyWatching = parsed.values["nobody-watching"];
  const { replace } = parsed.values;
  if (((nobodyWatching || replace !== undefined) && !on) || replace?.trim() === "")
    return undefined;
  const shown = { folder: folderOf(tasks), without: numbers(without), title, titlesOfNew };
  const fetch = parsed.values["fetch-packages"] ?? false;
  const install = (signal: AbortSignal) => linkWithPackages(fetch, { signal });
  return { ...shown, on, app, ways, nobodyWatching, replace, install };
}

/** Returns the exit code: 0 done, 1 it didn't work, 2 asked for wrongly. */
export async function main(args: string[]): Promise<number> {
  try {
    const options = optionsFrom(args);
    if (!options) {
      console.error(USAGE);
      return 2;
    }
    if (options === "stop") {
      console.log((await new RunningFile().stop()) ?? "No canvas is running. Nothing was done.");
      return 0;
    }
    if ("preview" in options) {
      const { folder, without } = options.preview;
      console.log(preview(await firstBoard(folder, without), await macNames()));
      return 0;
    }
    const ending = new AbortController();
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
      process.once(name, () => ending.abort());
    return (await show(options, console.log, ending.signal)) ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Something unexpected happened.");
    return 1;
  }
}
