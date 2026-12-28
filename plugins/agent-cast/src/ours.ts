// Whether what a device shows is still ours, for how long `show` stays with it, and its end.
import { connected, type World } from "./commands.ts";
import { type App, Connection, type Loaded, RECEIVER } from "./connection.ts";
import type { Device } from "./devices.ts";
import { Plain } from "./plain.ts";
import { isSame, type Shown } from "./shown.ts";

/** `empty`: our session with nothing in it. `unsure`: the device doesn't say enough. */
export type Whose = "ours" | "empty" | "unsure" | "other";

export const MAYBE = `The picture may still be there. "stop" ends it if the device then says that it is ours.`;

/** Ours is only what the device names as ours at this moment, by its random address or its number.
 *  The same session isn't enough: somebody else may have loaded something into it since. */
export async function whose(
  { lookMs }: World,
  connection: Connection,
  app: App,
  shown: Shown | undefined,
): Promise<Whose> {
  if (app.appId !== (shown?.appId ?? RECEIVER) || app.sessionId !== shown?.sessionId)
    return "other";
  // Nobody else loads anything into a receiver of our own.
  if (shown.appId) return "ours";
  let loaded = await connection.loaded(app);
  if (loaded.length === 0) {
    // Somebody may be about to load something.
    await Bun.sleep(Math.min(lookMs, 1000));
    loaded = await connection.loaded(app);
  }
  return whoseIs(loaded, shown);
}

/** The same for what one session of Google's receiver has loaded. */
export function whoseIs(loaded: Loaded[], shown: Shown | undefined): Whose {
  if (loaded.length === 0) return "empty";
  const all = loaded.map(({ url, mediaSessionId: id, loading }): Whose => {
    if (url !== undefined) return url === shown?.url ? "ours" : "other";
    // What the number means while something is loading isn't documented.
    if (loading || id === undefined || shown?.mediaSessionId === undefined) return "unsure";
    return id === shown.mediaSessionId ? "ours" : "other";
  });
  return all.find((one) => one === "other") ?? all.find((one) => one === "unsure") ?? "ours";
}

export type End = "ended" | "gone" | "other" | "unsure";

/** Ends ours, and only that. Forgets it only once it is certain that it is gone, or `stop` couldn't
 *  end it any more. */
export async function cleanUp(world: World, device: Device, shown: Shown): Promise<End> {
  const { memory } = world;
  // Another `show` has put its own picture there since, or `stop` has ended ours.
  if (!isSame(await memory.get(device.id), shown)) return "gone";
  // Over a new connection, because the old one may be what has failed.
  const end = await connected(world, device, async (connection): Promise<End> => {
    const app = await connection.running();
    if (!app) return "gone";
    const now = await whose(world, connection, app, shown);
    if (now === "other" || now === "unsure") return now;
    await connection.stop(app);
    return "ended";
  });
  if (end !== "unsure") await memory.forget(device.id, shown);
  return end;
}

export type Why = "gone" | "interrupted" | "late";

/** Looks again and again until the picture is gone, it is to end, or the time is over. A break in the
 *  connection doesn't matter as long as the device comes back. */
export async function stay(
  world: World,
  device: Device,
  first: Connection,
  shown: Shown,
  ms: number,
): Promise<Why> {
  const { signal, answerMs, lookMs, awayMs } = world;
  const { promise: over, resolve } = Promise.withResolvers<void>();
  signal.addEventListener("abort", () => resolve(), { once: true });
  // By the clock, so that the time goes on while the Mac sleeps.
  const end = Date.now() + ms;
  let connection: Connection | undefined = first;
  let away: { ms: number; since: number } | undefined;
  try {
    for (;;) {
      if (signal.aborted) return "interrupted";
      if (Date.now() >= end) return "late";
      try {
        connection ??= await Connection.open(device, answerMs);
        const app = await connection.running();
        const now = app ? await whose(world, connection, app, shown) : "other";
        away = undefined;
        if (now === "other" || now === "empty") return "gone";
      } catch (error) {
        if (!(error instanceof Plain)) throw error;
        connection?.close();
        connection = undefined;
        const now = Date.now();
        // From the first failure on. One look can't take longer than this, only a Mac that sleeps.
        const most = lookMs + 5 * answerMs;
        away = { ms: away ? away.ms + Math.min(now - away.since, most) : 0, since: now };
        if (away.ms >= awayMs) throw new Plain(`"${device.name}" no longer answers.`);
      }
      await Promise.race([Bun.sleep(Math.min(lookMs, Math.max(0, end - Date.now()))), over]);
    }
  } finally {
    connection?.close();
  }
}
