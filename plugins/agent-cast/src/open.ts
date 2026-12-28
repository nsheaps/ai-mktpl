// Keeps a page of another program on one device: as a receiver of our own that runs there, or
// mirrored from Chrome on this Mac. The other program talks to it by lines of JSON.
// It ends another app only if the user was told of just that one.
import { busy, connected, notItsCastScreen, saysNow, type World } from "./commands.ts";
import type { App, Connection } from "./connection.ts";
import { choose, type Device } from "./devices.ts";
import { Plain } from "./plain.ts";
import { BEFORE, isCalled, type State } from "./state.ts";
import { Tab } from "./tab.ts";

const NAMESPACE = "urn:x-cast:agent-canvas";
/** A receiver of our own is loaded from the internet first. */
const LAUNCH_MS = 30_000;

export type Line =
  | { type: "opened"; before?: string }
  | { type: "message"; data: unknown }
  | { type: "closed"; why: string; end?: true };

export type OpenWorld = World & {
  /** Lines for the receiver. Their end means that all shall end. */
  lines(): AsyncIterable<string>;
  say(line: Line): void;
  chrome(): string;
  /** For Chrome to find the device. */
  findMs: number;
};

/** What the user's request covers, because they were told of it when the TV was found. */
export type Told = { nobodyWatching?: boolean; replace?: string };

export type What = { app: string } | { url: URL };

/** From the command's words. The receiver's ID isn't secret, but it isn't in the code either. */
export function whatToOpen(app: string | undefined, address: string | undefined): What {
  if (app !== undefined && address === undefined) {
    if (/^[0-9A-F]{8}$/i.test(app)) return { app: app.toUpperCase() };
    throw new Plain("A receiver's ID has 8 letters and digits. Nothing was done.", 2);
  }
  const url = app === undefined && address ? URL.parse(address) : null;
  if (!url || url.href !== `http://127.0.0.1:${url.port}/` || !url.port)
    throw new Plain(
      "Name --app with a receiver's ID, or a page of this Mac as http://127.0.0.1:<port>/. Nothing was done.",
      2,
    );
  return { url };
}

export async function open(
  world: OpenWorld,
  on: string,
  what: What,
  told: Told = {},
): Promise<string> {
  const devices = await world.find();
  const device = choose(devices, on);
  if (device.kind !== "screen")
    throw new Plain(`"${device.name}" isn't known to have a screen. Nothing was done.`, 2);
  let tell: ((text: string) => void) | undefined;
  const ended = new AbortController();
  void (async () => {
    for await (const line of world.lines()) if (line.trim()) tell?.(line);
  })()
    .catch(() => {})
    .finally(() => ended.abort());
  const signal = AbortSignal.any([world.signal, ended.signal]);
  const free = (connection: Connection) => checkFree(device, connection, told);
  if ("app" in what)
    await runReceiver(world, device, what.app, signal, free, (way) => {
      tell = way;
    });
  else {
    if (devices.filter(({ name }) => name === device.name).length > 1)
      throw new Plain(`Two devices are called "${device.name}". Nothing was done.`, 2);
    await mirrorTab(world, device, what.url, signal, free);
  }
  return `Ended on "${device.name}". ${await saysNow(world, device)}`;
}

async function runReceiver(
  world: OpenWorld,
  device: Device,
  appId: string,
  signal: AbortSignal,
  free: (connection: Connection) => Promise<State>,
  setWay: (tell: (text: string) => void) => void,
): Promise<void> {
  let ours: ((app: App) => boolean) | undefined;
  try {
    await connected(world, device, async (connection) => {
      const before = await free(connection);
      if (signal.aborted) return;
      // It wasn't running just now, or was to be replaced. So one with this ID is ours, also if the answer comes too late.
      ours = (app) => app.appId === appId;
      const app = await connection.launch(appId, LAUNCH_MS);
      ours = ({ sessionId }) => sessionId === app.sessionId;
      await world.memory.set(device.id, { sessionId: app.sessionId, appId });
      connection.keep(app, NAMESPACE, (data) => world.say({ type: "message", data }));
      setWay((text) => connection.tell(text));
      world.say(openedAfter(before));
      const why = await Promise.race([aborted(signal), connection.over]);
      if (why) world.say({ type: "closed", why });
    });
  } finally {
    // Over a new connection, because the old one may be what has failed.
    if (ours) await endReceiver(world, device, ours);
  }
}

async function endReceiver(
  world: OpenWorld,
  device: Device,
  ours: (app: App) => boolean,
): Promise<void> {
  await connected(world, device, async (connection) => {
    const app = await connection.running();
    if (app && ours(app)) await connection.stop(app);
  });
  await world.memory.set(device.id, undefined);
}

async function mirrorTab(
  world: OpenWorld,
  device: Device,
  url: URL,
  signal: AbortSignal,
  free: (connection: Connection) => Promise<State>,
): Promise<void> {
  const ready = () => connected(world, device, free);
  const { name } = device;
  const program = world.chrome();
  await ready();
  let before: State | undefined;
  const again = async () => {
    before = await ready();
  };
  const tab = await Tab.start({ program, name, signal, findMs: world.findMs, ready: again }, url);
  let begun: string | undefined;
  try {
    world.say(openedAfter(before));
    begun = await session(world, device).catch(() => undefined);
    // Not ours yet, so it can't tell later that ours is gone.
    if (begun === before?.app?.sessionId) begun = undefined;
    const why = await Promise.race([aborted(signal), tab.over]);
    if (why) world.say({ type: "closed", why });
  } finally {
    await tab.close();
  }
  // Only the device itself can say that it no longer shows it.
  for (let tries = 0; tries < 20; tries++) {
    const now = await session(world, device);
    if (now === undefined || (begun !== undefined && now !== begun)) return;
    await Bun.sleep(500);
  }
  throw new Plain(`Chrome has ended, but "${name}" may still show something.`);
}

const openedAfter = (before?: State): Line => ({
  type: "opened",
  ...(before?.elsewhere && { before: BEFORE }),
});

const session = async (world: World, device: Device) =>
  (await connected(world, device, (connection) => connection.running()))?.sessionId;

/** An app that the user was told of may still run. Any other one is left alone. */
async function checkFree(
  device: Device,
  connection: Connection,
  { nobodyWatching, replace }: Told,
): Promise<State> {
  const state = await connection.state();
  const { app, elsewhere } = state;
  if (app && !isCalled(app, replace)) throw busy(device, app);
  if (elsewhere && !nobodyWatching) throw notItsCastScreen(device);
  return state;
}

function aborted(signal: AbortSignal): Promise<undefined> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  if (signal.aborted) resolve(undefined);
  else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  return promise;
}
