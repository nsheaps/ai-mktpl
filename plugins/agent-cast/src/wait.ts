// Waits until one named device is in the network and answers. Only reads: it starts and ends nothing.
import { connected, type World } from "./commands.ts";
import { choose } from "./devices.ts";
import { Plain } from "./plain.ts";
import { inWords } from "./state.ts";

/** Between two searches. Each search takes some seconds itself. */
const PAUSE_MS = 10_000;
const LONGEST = 120;

export function minutesFrom(text: string | undefined): number {
  if (text === undefined) return 10;
  const minutes = Number(text);
  if (/^\d+$/.test(text) && minutes >= 1 && minutes <= LONGEST) return minutes;
  throw new Plain(`--minutes takes a whole number from 1 to ${LONGEST}. Nothing was done.`, 2);
}

export async function wait(
  world: World,
  on: string,
  minutes: number,
  { ms = minutes * 60_000, pauseMs = PAUSE_MS } = {},
): Promise<string> {
  const { promise: over, resolve: end } = Promise.withResolvers<void>();
  const timer = setTimeout(end, ms);
  world.signal.addEventListener("abort", () => end(), { once: true });
  if (world.signal.aborted) end();
  const ending = new AbortController();
  let going = true;
  void over.then(() => (going = false));
  let listed = false;
  try {
    while (going) {
      // A look that is still running at the end isn't waited for. It only reads.
      const found = await Promise.race([look(world, on, ending.signal), over]);
      if (typeof found === "string") return found;
      listed ||= found?.listed ?? false;
      await Promise.race([Bun.sleep(pauseMs), over]);
    }
  } finally {
    clearTimeout(timer);
    ending.abort();
  }
  if (world.signal.aborted) throw new Plain("Interrupted. Nothing was done.");
  const time = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  throw new Plain(
    listed
      ? `The device was in the network but didn't say what it is doing within ${time}. It may be asleep, and then it has to be turned on with its remote. Nothing was done.`
      : `No Cast device with the name given with --on was found within ${time}. It may be off, in another network, or have another name: "list" shows the names. Nothing was done.`,
  );
}

async function look(
  world: World,
  on: string,
  ending: AbortSignal,
): Promise<string | { listed: boolean }> {
  const wanted = on.trim().toLowerCase();
  const devices = await world.find(ending);
  if (!devices.some(({ name, address }) => [name.toLowerCase(), address].includes(wanted)))
    return { listed: false };
  // Two of one name are refused here: it names the way on, the address.
  const device = choose(devices, on);
  try {
    const state = await connected(world, device, (connection) => connection.state());
    return `"${device.name}" answers. It says: ${inWords(state)}.`;
  } catch (error) {
    // Its entry may be older than its switching off. The next look tells.
    if (error instanceof Plain) return { listed: true };
    throw error;
  }
}
