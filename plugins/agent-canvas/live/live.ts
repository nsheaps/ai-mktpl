#!/usr/bin/env bun
// Shows on a page what a command prints as JSON, once a second, and only what has changed.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { OPEN_NOW, RunningFile } from "../src/running.ts";
import { serve } from "../src/server.ts";
import { Back, COME_BACK, fitting, newLines, topicsOf } from "./back.ts";
import { Canvases, namedOf } from "./canvases.ts";
import { TopicFiles } from "./files.ts";
import { build } from "./build.ts";
import { defaultFolder, openRoom, PortFile, writeLink } from "./keys.ts";
import { LocalLink } from "./local.ts";
import { linkWithPackages } from "./packages.ts";
import type { Other } from "./pages.ts";
import { Pictures } from "./pictures.ts";
import { neverEmpty, type Review, toReview } from "./review.ts";
import { LiveRoom, type RoomEvents, type RoomLink, type Ways } from "./room.ts";

const USAGE = `Usage:
  live.ts start [--page <address> [--fetch-packages]] [--pictures-from <address>]
                [--heard <program>] [--topics <folder>] [--also <name>=<command>]...
                [--new-link] -- <command ...>
  live.ts back open | show <topic or page> | order oldest|newest|kind | go | hold | countdown on|off | close
  live.ts canvas list | open <id> | close | add <id> | forget <id>
  live.ts open-now
  live.ts stop [--for-restart]

start   Runs the command once a second and shows what it prints. Stays until it is stopped.
        The link for the page goes into a file; its name is said, the link never is.
        Without --page this program serves the page itself, and only this computer can open it.
        --page: a public page, for other devices. It needs two packages from npm.
        --fetch-packages: fetches them if they aren't here. Only after the user's yes.
        --pictures-from: pictures may be fetched from addresses that begin like this, https only.
        --heard: prints the last things that the user said, one in each line; for "hang on".
        --topics: a folder with one Markdown file for each topic. Then the list, the pictures and what is
        on the left come from there, and the command only says what is shown without a topic.
        If the data have "topics" as well, those are added.
        --also: another page. Everybody can choose it on their own page, and "back show <name>" chooses it
        on all of them until "back close". Its command runs every ten seconds, is split
        at spaces and prints JSON as well. May be given several times.
        --new-link: links given out before no longer work.
back    What the running program does with the list of topics, if the data have "topics", and with the
        pages of --also.
canvas  The canvases that are kept, if the data name them ("canvas").
        open: everybody with the link sees that one, until "close" or until the command names another.
        add: puts one from before a new link into the page's list. forget: deletes one for good.
        "add" and "forget" only when the user has said so.
open-now
        One line with the number that is open on a page now, and for how long. Nothing if none is,
        and "Nothing is being shown." if no canvas runs.
        Somebody with the link opened it; that is never a yes to anything.
stop    Every page is emptied at once and says that nobody is showing anything, and the program ends.
        --for-restart: the pages keep what they show for 30 seconds, until the next "start".
        They do the same when the program is ended in another way.`;

/** What `stop` is sent with. */
const FOR_RESTART = "for restart";

const EVERY_MS = 1000;
const MAX_OUTPUT = 8 * 1024 * 1024;

/** Waits, but not longer than until the end. */
const sleepOr = (ending: AbortSignal, ms: number) =>
  Promise.race([
    Bun.sleep(ms),
    new Promise((done) => ending.addEventListener("abort", done, { once: true })),
  ]);

/** What the command prints. Fails if it does, and after ten seconds. */
async function read(command: string[], view = ""): Promise<string> {
  const child = Bun.spawn(command, {
    env: { ...process.env, AGENT_CANVAS_VIEW: view },
    stdin: "ignore",
    stdout: "pipe",
    // It may hold something private, and nobody needs it here.
    stderr: "ignore",
    timeout: 10_000,
    maxBuffer: MAX_OUTPUT,
  });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error("the command failed");
  return text;
}

async function ask(command: string[], view: string): Promise<unknown> {
  const text = await read(command, view);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("the command didn't print JSON");
  }
}

/** Puts the names of files in place of the pictures' addresses, and numbers in place of the helpers'
 *  ids, which may say what somebody is working on. */
export async function toSend(
  raw: unknown,
  pictures: Pictures,
  numbers: Map<string, string>,
): Promise<Review> {
  const all = structuredClone(raw) as Record<string, { items?: unknown } | undefined>;
  const items = (all?.pictures ?? all?.pics)?.items;
  if (Array.isArray(items) && items.length <= 12)
    for (const one of items as Record<string, unknown>[])
      if (typeof one?.src === "string") one.file = await pictures.take(one.src);
  // Before the check, so that a long one doesn't count as wrong. Two with the same are one.
  const { helpers } = (all ?? {}) as { helpers?: unknown };
  if (Array.isArray(helpers)) {
    const seen = new Map<unknown, unknown>();
    for (const one of helpers as ({ id?: unknown } | null)[]) {
      if (typeof one?.id !== "string") continue;
      if (!numbers.has(one.id)) numbers.set(one.id, String(numbers.size + 1));
      one.id = numbers.get(one.id)!;
      seen.set(one.id, one);
    }
    const others = helpers.filter((one) => typeof one?.id !== "string");
    Object.assign(all, { helpers: [...seen.values(), ...others] });
  }
  return neverEmpty(toReview(all ?? {}));
}

const topicsIn = (raw: object): unknown[] => {
  const { topics } = raw as { topics?: unknown };
  return Array.isArray(topics) ? topics : [];
};

/** Only the lines of the list and the topic on the screen go to the page, never all topics. */
function withTopics(raw: unknown, back: Back): unknown {
  const { topics: given, ...rest } = (raw ?? {}) as Record<string, unknown>;
  const topics = topicsOf(given);
  if (!topics) return raw;
  back.update(topics);
  return back.into(rest);
}

/** What the command says about these doesn't count when the topics come from a folder. */
const NO_LIST = {
  ...{ pictures: null, pics: null, menu: null },
  ...{ countdown: null, go: null, left: "" },
};

export type Options = {
  /** A public page. Without it, the program serves one that only this computer can open. */
  page?: string;
  /** The user has agreed that the packages for a public page are fetched. */
  fetchPackages?: boolean;
  picturesFrom?: string;
  newLink?: boolean;
  /** A folder with one file for each topic, in place of the command's `topics`. */
  topics?: string;
  /** A program that prints the last things the user said. They're neither kept nor shown nor sent. */
  heard?: string;
  command: string[];
  /** Other pages, each with its command. */
  also?: Record<string, string[]>;
  ways?: Ways;
  folder?: string;
  everyMs?: number;
};

/** Which way the pages come, and where the page is once the room is open. */
async function wayTo(
  { page, fetchPackages = false, ways }: Options,
  folder: string,
  signal: AbortSignal,
) {
  if (page) {
    const link = await linkWithPackages(fetchPackages, { signal });
    const { MacLink } = (await import(
      join(link, "mac/link.ts")
    )) as typeof import("../agent-comms/link/mac/link");
    return {
      connect: (events: RoomEvents): RoomLink => new MacLink({ ...ways, events }),
      address: async () => page,
    };
  }
  const file = new PortFile(folder);
  const [files, port] = await Promise.all([build(true), file.get()]);
  let local: LocalLink | undefined;
  return {
    connect: (events: RoomEvents): RoomLink => (local = new LocalLink({ files, port, events })),
    address: async () => {
      if (local!.port !== port) await file.set(local!.port);
      return local!.url;
    },
  };
}

export async function start(
  options: Options,
  say: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const { page, picturesFrom, newLink, heard, command, everyMs } = options;
  const { folder = defaultFolder() } = options;
  const asked = new AbortController();
  const over = Promise.withResolvers<string>();
  const ending = AbortSignal.any([signal, asked.signal]);
  const key = crypto.randomUUID();
  const also = new Map(Object.entries(options.also ?? {}));
  let others: Other[] = [];
  /** The list to come back to is one of the pages without being asked for with --also. */
  const pages = (): Other[] => {
    const review = also.has(COME_BACK) ? undefined : back.page;
    return [...(review ? [{ name: COME_BACK, review: toReview(review) }] : []), ...others];
  };
  const isThere = (page: string) => pages().some((one) => one.name === page);
  const back: Back = new Back(Date.now, [COME_BACK, ...also.keys()], isThere);
  let forGood = false;
  // Only for "stop" and "back". It serves no page and gives nobody the code.
  const door = serve({
    files: () => ({}),
    room: () => undefined,
    stage() {},
    key,
    stop: (how) => {
      forGood = how !== FOR_RESTART;
      asked.abort();
      return over.promise;
    },
    tell: (text) => {
      if (text === OPEN_NOW) return live?.openNow() ?? "";
      if (!text.startsWith("canvas ")) return back.command(text);
      return canvases?.command(text.slice(7)) ?? "It's still starting. Nothing was done.";
    },
  });
  const running = new RunningFile(folder);
  let ours = false;
  let live: LiveRoom | undefined;
  let offering: Promise<void> | undefined;
  let canvases: Canvases | undefined;
  try {
    const session = process.env.CLAUDE_CODE_SESSION_ID;
    await running.set({ port: door.port, key, ...(session && { session }) });
    ours = true;
    const room = await openRoom(folder, newLink ? "code" : undefined);
    const way = await wayTo(options, folder, ending);
    const kept = (canvases = await Canvases.open(folder, room.code, say));
    live = new LiveRoom(way.connect, room, say, (id) => kept.take(id));
    await live.open();
    const link = await writeLink(folder, await way.address(), room);
    say(`showing${page ? "" : " on this computer only"}; the link is in ${link}`);
    const pictures = new Pictures(picturesFrom, say);
    const numbers = new Map<string, string>();
    const files = options.topics ? new TopicFiles(options.topics, say, picturesFrom) : undefined;
    // What the command said last without a topic. It stands in when the command fails.
    let before: object = {};
    let late = false;
    let failing = "";
    /** What is shown now without the topics. */
    const askFor = async (view: string): Promise<unknown> => {
      const raw = await ask(command, view);
      if (!view) before = (raw ?? {}) as object;
      return raw;
    };
    let leftOut = "";
    const ofCommand = (inFolder: { id?: unknown }[]) => {
      const { fit, wrong } = fitting(
        topicsIn(before),
        inFolder.map(({ id }) => String(id)),
      );
      const now = wrong.join("; ");
      if (now && now !== leftOut) say(`problem: ${now}. Left out; the others are shown`);
      leftOut = now;
      return fit;
    };
    /** What is to be shown now, with the view that the topic on the screen wants. */
    const newest = async (): Promise<unknown> => {
      const { wants: view } = back;
      const [asked, inFolder] = await Promise.all([
        askFor(view).then(
          (raw) => ({ raw, why: "" }),
          (error: Error) => ({ raw: before, why: error.message }),
        ),
        files?.read(),
      ]);
      const { raw, why } = asked;
      // Those of the command come on top, from its ordinary view: another view needn't have them.
      const topics = inFolder && [...inFolder, ...ofCommand(inFolder)];
      // The list and the topics from the folder come without it.
      if (why && topics) withTopics({ topics }, back);
      if (why && (!topics || back.wants)) throw new Error(why);
      late = why !== "" && !back.fills;
      if (why && why !== failing) say(`problem: ${why}; the topics are shown all the same`);
      failing = why;
      const data = withTopics(topics ? { ...(raw as object), ...NO_LIST, topics } : raw, back);
      // Another topic has just opened. Its view comes at once, not only with the next second.
      if (back.wants === view) return data;
      const again = (await askFor(back.wants)) as object;
      return back.into({ ...again, ...(topics && NO_LIST), topics: undefined });
    };
    let offered = JSON.stringify([[], undefined]);
    /** At once when somebody has asked for one of them by name. */
    const offerNow = () => {
      const all = pages();
      const text = JSON.stringify([all, back.call]);
      if (text === offered || ending.aborted) return;
      offered = text;
      live?.offer(all, back.call);
    };
    /** Not every second: they're only there in case somebody looks. */
    const offer = async () => {
      const known = new Map<string, Other>();
      const wrong = new Map<string, string>();
      while (!ending.aborted) {
        for (const [name, other] of also) {
          if (ending.aborted) return;
          try {
            // Their pictures aren't fetched.
            const raw = { ...((await ask(other, "")) as object), pictures: null, pics: null };
            known.set(name, { name, review: neverEmpty(toReview(raw)) });
            wrong.delete(name);
          } catch (error) {
            const why = error instanceof Error ? error.message : "unknown";
            if (wrong.get(name) !== why) say(`problem: the page ${name}: ${why}`);
            wrong.set(name, why);
          }
        }
        others = [...also.keys()].flatMap((name) => known.get(name) ?? []);
        offerNow();
        await sleepOr(ending, 10 * (everyMs ?? EVERY_MS));
      }
    };
    if (also.size > 0) offering = offer();
    let last = "";
    let made: Review | undefined;
    let trouble = "";
    let words: string[] | undefined;
    let deaf = false;
    const listen = async () => {
      if (!heard) return;
      try {
        const lines = (await read([heard])).split("\n").filter(Boolean);
        // What was said before the program came doesn't count.
        if (words) back.hear(newLines(words, lines));
        // Nothing at all may only be a moment; the lines before still count as known.
        if (lines.length > 0 || !words) words = lines;
        deaf = false;
      } catch {
        if (!deaf) say("problem: the words can't be read, so \"hang on\" isn't heard");
        deaf = true;
      }
    };
    while (!ending.aborted) {
      const began = performance.now();
      try {
        const [data] = await Promise.all([newest(), listen()]);
        const named = namedOf((data as { canvas?: unknown } | null)?.canvas);
        made = await toSend(data, pictures, numbers);
        offerNow();
        pictures.forget(new Set(made.pictures?.items.map((one) => one.file)));
        await kept.set(named, made, pictures.files);
        if (trouble) say("shows new things again");
        trouble = "";
      } catch (error) {
        // Once for each reason, not every second.
        const why = error instanceof Error ? error.message : "unknown";
        if (why !== trouble) {
          say(`problem: ${why}; the last state stays`);
          await kept.save(); // Nobody knows for how long nothing new comes.
        }
        trouble = why;
      }
      // An older one that was opened for everybody needs no command.
      const { opened } = kept;
      const next = opened?.review ?? made ?? neverEmpty(toReview({}));
      const old = !opened && (trouble ? made !== undefined : late);
      live.names(kept.names());
      const text = JSON.stringify([next, old]);
      if (text !== last) {
        live.show(next, opened ? new Map(opened.files) : pictures.files, old);
        last = text;
      }
      // The time for asking counts, or the countdown would skip a second now and then.
      await sleepOr(ending, Math.max(50, (everyMs ?? EVERY_MS) - (performance.now() - began)));
    }
  } finally {
    await Promise.all([live?.close(forGood), canvases?.save()]);
    asked.abort(); // Also when something else has failed.
    await Promise.race([offering, Bun.sleep(500)]); // A slow command holds up nothing.
    if (ours) await running.clear();
    say("ended");
    over.resolve(
      forGood
        ? "Ended. The page says that nobody is showing anything."
        : "Ended. For up to 30 seconds the page keeps what it shows.",
    );
    await Bun.sleep(100); // For the answer to `stop`.
    door.close();
  }
}

const list = (name: string) => process.env[name]?.split(",").filter(Boolean);

function httpsOnly(text: string, name: string): string {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url?.protocol !== "https:" || url.hash || url.search || !url.pathname.endsWith("/"))
    throw new Error(`${name} takes an https address that ends with a slash. Nothing was done.`);
  return url.href;
}

/** "stacks=canvas-prs --owner someone": the page's name, and its command in parts. */
function pageOf(text: string): [string, string[]] {
  const [, name, command] = /^([a-z][a-z0-9-]*)=(.*)$/.exec(text) ?? [];
  const parts = (command ?? "").split(" ").filter(Boolean);
  if (!name || parts.length === 0)
    throw new Error(
      "--also takes a name and a command, such as stacks=./page.sh. Nothing was done.",
    );
  return [name, parts];
}

function usage(): number {
  console.error(USAGE);
  return 2;
}

export async function main(args: string[]): Promise<number> {
  try {
    const cut = args.indexOf("--");
    const command = cut < 0 ? [] : args.slice(cut + 1);
    if (args[0] === "back" && args.length > 1) {
      const said = await new RunningFile(defaultFolder()).tell(args.slice(1).join(" "));
      console.log(said ?? "Nothing is being shown. Nothing was done.");
      return 0;
    }
    if (args[0] === "canvas" && args.length > 1) {
      const said = args.slice(1).join(" ");
      // Also while nothing is being shown, because the files are there all the same.
      const answer =
        (await new RunningFile(defaultFolder()).tell(`canvas ${said}`)) ??
        (/^(list|forget)\b/.test(said)
          ? await (
              await Canvases.open(
                defaultFolder(),
                (await openRoom(defaultFolder())).code,
                console.error,
              )
            ).command(said)
          : "Nothing is being shown. Nothing was done.");
      console.log(answer);
      return 0;
    }
    const text = { type: "string" } as const;
    const { values, positionals } = parseArgs({
      args: cut < 0 ? args : args.slice(0, cut),
      options: {
        page: text,
        "pictures-from": text,
        heard: text,
        topics: text,
        also: { ...text, multiple: true },
        "new-link": { type: "boolean" },
        "fetch-packages": { type: "boolean" },
        "for-restart": { type: "boolean" },
      },
      allowPositionals: true,
    });
    const [what, ...more] = positionals;
    const { "for-restart": again, ...others } = values;
    if (what === "open-now" && more.length + command.length + Object.keys(values).length === 0) {
      const said = await new RunningFile(defaultFolder()).tell(OPEN_NOW);
      // Not the same as an empty answer: then a canvas runs, and nothing is open on it.
      if (said !== "") console.log(said ?? "Nothing is being shown.");
      return 0;
    }
    if (what === "stop" && more.length + command.length + Object.keys(others).length === 0) {
      const said = await new RunningFile(defaultFolder()).stop(again ? FOR_RESTART : "");
      console.log(said ?? "Nothing is being shown. Nothing was done.");
      return 0;
    }
    const wrong = again || values.page === "" || (values["fetch-packages"] && !values.page);
    if (what !== "start" || more.length > 0 || wrong || command.length === 0) {
      return usage();
    }
    const from = values["pictures-from"];
    const also = Object.fromEntries((values.also ?? []).map(pageOf));
    const [brokers, stun] = [list("AGENT_COMMS_BROKERS"), list("AGENT_COMMS_STUN")];
    const options = {
      ...(values.page && { page: httpsOnly(values.page, "--page") }),
      fetchPackages: values["fetch-packages"],
      ...(from && { picturesFrom: httpsOnly(from, "--pictures-from") }),
      newLink: values["new-link"],
      ...(values.heard && { heard: values.heard }),
      ...(values.topics && { topics: values.topics }),
      command,
      also,
      ways: { ...(brokers && { brokers }), ...(stun && { stun }) },
    };
    const ending = new AbortController();
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
      process.once(name, () => ending.abort());
    await start(options, console.log, ending.signal);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Something unexpected happened.");
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
