import { type App, Connection, RECEIVER } from "./connection.ts";
import { choose, type Device } from "./devices.ts";
import type { Picture } from "./picture.ts";
import { Plain } from "./plain.ts";
import { serve } from "./serve.ts";
import { isSame, type Memory, type Shown } from "./shown.ts";
import { cleanUp, MAYBE, stay, whose, type Whose, whoseIs, type Why } from "./ours.ts";
import type { Told } from "./open.ts";
import { BEFORE, inWords, isCalled, nameOf, NO_ANSWER, wordFor } from "./state.ts";

/** What the commands need from outside; a test puts its own in. */
export type World = {
  /** The signal ends a search that is still running. */
  find(signal?: AbortSignal): Promise<Device[]>;
  picture(what: string, signal: AbortSignal): Promise<Picture>;
  memory: Memory;
  /** For one answer of the device. */
  answerMs: number;
  /** For the device to fetch the picture. */
  fetchMs: number;
  /** Between two looks whether the picture is still there. */
  lookMs: number;
  /** How long a device may not answer while its picture is up. */
  awayMs: number;
  /** For what is to be said while a command goes on. */
  tell(text: string): void;
  /** Ctrl-C, or the end of the process in another orderly way. */
  signal: AbortSignal;
};

/** For a list, a device that is slow counts as asleep. Once for connecting, once for its answer. */
const LIST_MS = 3000;

/** Asks each screen what it is doing: whoever hears of a device should hear that at once. */
export async function list(world: World): Promise<string> {
  const devices = await world.find();
  if (devices.length === 0) return "No Cast devices found.";
  const quick = { ...world, answerMs: Math.min(world.answerMs, LIST_MS) };
  const rows = await Promise.all(
    devices.map(async (device) => {
      const { name, kind, model, address } = device;
      const says =
        kind === "screen"
          ? await connected(quick, device, (connection) => connection.state()).then(
              inWords,
              () => NO_ANSWER,
            )
          : "";
      return [name, kind, model, address, says];
    }),
  );
  const all = [["NAME", "KIND", "MODEL", "ADDRESS", "SAYS"], ...rows];
  const widths = [0, 1, 2, 3].map((column) => Math.max(...all.map((row) => row[column]!.length)));
  return all
    .map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** What `show` may put its picture over without being told. */
const FREE: Whose[] = ["ours", "empty"];

type Time = { hours?: number; ms?: number };

const HOURS = 12;
const MOST_HOURS = 168;

export function hoursFrom(text: string | undefined): number {
  if (text === undefined) return HOURS;
  const hours = Number(text);
  if (/^\d+$/.test(text) && hours >= 1 && hours <= MOST_HOURS) return hours;
  throw new Plain(`--hours takes a whole number from 1 to ${MOST_HOURS}. Nothing was done.`, 2);
}

/** Goes on until the picture is gone, it is interrupted or the time is over, because the device may
 *  ask for the picture again. */
export async function show(
  world: World,
  what: string,
  on: string,
  { replace, nobodyWatching, hours = HOURS, ms = hours * 3_600_000 }: Told & Time = {},
): Promise<string> {
  const device = choose(await world.find(), on);
  if (device.kind === "unknown")
    throw new Plain(`"${device.name}" doesn't say whether it has a screen. Nothing was done.`, 2);
  if (device.kind !== "screen")
    throw new Plain(`"${device.name}" is a ${device.kind} and has no screen. Nothing was done.`, 2);
  const picture = await world.picture(what, world.signal);
  return connected(world, device, async (connection) => {
    const { app: before, elsewhere } = await connection.state();
    const shown = await world.memory.get(device.id);
    const ours = before && FREE.includes(await whose(world, connection, before, shown));
    const known = before && isCalled(before, replace);
    if (before && !ours && !known) throw busy(device, before);
    // Also if our own picture is still there: somebody may have changed the input since.
    if (elsewhere && !nobodyWatching) throw notItsCastScreen(device);
    const also = () => {
      // Somebody may have started something after we asked.
      const ended = connection.other ?? (ours ? undefined : before);
      world.tell(
        `Shown on "${device.name}", as it says itself. Only somebody who looks at it can tell whether it can be seen.${ended ? ` This ended ${nameOf(ended)}.` : ""}${elsewhere ? ` ${BEFORE}` : ""}`,
      );
    };
    // What they were told of may be in Google's own receiver, and ours then joins that one.
    const joins = known && before.appId === RECEIVER ? before.sessionId : undefined;
    const time = `${hours} hour${hours === 1 ? " is" : "s are"} over. `;
    return present(world, device, connection, picture, joins, ours ? shown : undefined, also, {
      ms,
      time,
    });
  });
}

/** Only what the user was told of may be ended for them, and they may not know of this one. */
export const busy = ({ name }: Device, app: App): Plain =>
  new Plain(
    `"${name}" is busy with ${nameOf(app)}. Nothing was done. If the user knew of that when they asked, add --replace "${wordFor(app)}".`,
    2,
  );

/** Some TVs may always say that, so the user's word counts here. A running Cast app is another matter. */
export const notItsCastScreen = ({ name }: Device): Plain =>
  new Plain(
    `"${name}" says that it isn't showing its Cast screen. TVs with Cast built in may always say that, and somebody may be watching something else. Nothing was done. If the user has asked for it on this TV, add --nobody-watching.`,
    2,
  );

async function present(
  world: World,
  device: Device,
  connection: Connection,
  picture: Picture,
  /** The session of Google's receiver that the user knew of. */
  joins: string | undefined,
  ours: Shown | undefined,
  up: () => void,
  { ms, time }: { ms: number; time: string },
): Promise<string> {
  const served = serve(picture, connection.ownAddress, device.address);
  let sent = false;
  let isUp = false;
  try {
    checkGoingOn(world.signal);
    const app = await connection.launch();
    // At once, so that `stop` knows it whatever happens next.
    const shown: Shown = { sessionId: app.sessionId, url: served.url };
    await world.memory.set(device.id, shown);
    let why: Why;
    try {
      // The receiver may be one that somebody else has started since we asked.
      const last = ours?.sessionId === app.sessionId ? ours : undefined;
      if (app.sessionId !== joins && !FREE.includes(whoseIs(await connection.loaded(app), last))) {
        // Not ours, so it isn't for `stop` to end either.
        await world.memory.forget(device.id, shown);
        throw new Plain(`"${device.name}" has begun to show something else. It was left alone.`, 2);
      }
      checkGoingOn(world.signal);
      sent = true;
      const work = connection
        .load(app, served.url, picture.type)
        .then((number) => (shown.mediaSessionId = number))
        .then(() => inTime(served.fetched, world.fetchMs, device.name))
        .then(() => comesUp(world, device, connection, app, shown));
      await Promise.race([work, interrupted(world.signal)]);
      // So that `stop` recognises it, too.
      if (isSame(await world.memory.get(device.id), shown))
        await world.memory.set(device.id, shown);
      isUp = true;
      up();
      why = await stay(world, device, connection, shown, ms);
    } catch (error) {
      await served.close(0);
      // Leave no empty receiver on the screen. If that fails too, the first reason still counts.
      const end = await cleanUp(world, device, shown).catch(() => "unsure" as const);
      if (!(error instanceof Plain)) throw error;
      const more =
        end === "unsure"
          ? sent
            ? MAYBE
            : OPEN
          : isUp && end === "ended"
            ? "The picture was ended."
            : "";
      throw new Plain(`${error.message} ${more}`.trim(), error.exit);
    }
    const end = await cleanUp(world, device, shown).catch(() => "unsure" as const);
    const late = why === "late" ? time : "";
    if (end === "unsure")
      throw new Plain(`${late}It isn't certain that it ended on "${device.name}". ${MAYBE}`);
    // Also if it was gone by itself: our receiver may still have been there, with nothing in it.
    return end === "ended" && why !== "gone"
      ? `${late}Ended on "${device.name}".`
      : `${late}"${device.name}" no longer shows the picture.`;
  } finally {
    await served.close(0);
  }
}

/** The device has asked for it at least once, but that alone doesn't bring it onto the screen. */
async function comesUp(
  world: World,
  { name }: Device,
  connection: Connection,
  app: App,
  shown: Shown,
): Promise<void> {
  const end = performance.now() + world.fetchMs;
  for (;;) {
    const said = await connection.fares(app, shown.url!, shown.mediaSessionId);
    if (said === "PAUSED" || said === "PLAYING") return;
    if (said.endsWith("ERROR") || performance.now() >= end)
      throw new Plain(`"${name}" asked for the picture but doesn't show it. It says: ${said}.`);
    await Bun.sleep(Math.min(world.lookMs, 200));
  }
}

const OPEN = `Google's receiver may still be open there. "stop" ends it if nothing else is in it.`;
const INTERRUPTED = "Interrupted.";

function checkGoingOn(signal: AbortSignal): void {
  if (signal.aborted) throw new Plain(INTERRUPTED);
}

function interrupted(signal: AbortSignal): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>();
  const why = new Plain(INTERRUPTED);
  if (signal.aborted) reject(why);
  else signal.addEventListener("abort", () => reject(why), { once: true });
  return promise;
}

export async function stop(world: World, on: string): Promise<string> {
  const device = choose(await world.find(), on);
  const shown = await world.memory.get(device.id);
  if (!shown) return `Nothing on "${device.name}" was started from here. Nothing was done.`;
  const end = await cleanUp(world, device, shown);
  if (end === "ended") return `Stopped on "${device.name}". ${await saysNow(world, device)}`;
  if (end === "other") return `"${device.name}" now runs something else. It was left alone.`;
  if (end === "gone") return `"${device.name}" no longer shows it.`;
  throw new Plain(
    `"${device.name}" doesn't say what it is showing, so it was left alone. If it is still the picture, end it on the TV.`,
  );
}

/** After an end: only the device can say what is there now, and that isn't always what one sees. */
export const saysNow = (world: World, device: Device): Promise<string> =>
  connected(world, device, (connection) => connection.state()).then(
    (state) => `It now says: ${inWords(state)}.`,
    () => "It doesn't say what it is doing now.",
  );

export async function connected<T>(
  { answerMs }: World,
  device: Device,
  work: (connection: Connection) => Promise<T>,
): Promise<T> {
  const connection = await Connection.open(device, answerMs);
  try {
    return await work(connection);
  } finally {
    connection.close();
  }
}

async function inTime(what: Promise<void>, ms: number, name: string): Promise<void> {
  const { promise: late, reject } = Promise.withResolvers<void>();
  const why = `"${name}" didn't fetch the picture from this Mac. A firewall may be in the way.`;
  const timer = setTimeout(() => reject(new Plain(why)), ms);
  await Promise.race([what, late]).finally(() => clearTimeout(timer));
}
