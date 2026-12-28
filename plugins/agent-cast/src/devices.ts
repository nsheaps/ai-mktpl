// Finds Cast devices with macOS's own dns-sd. Only asks the network who is there; connects to nobody.
import { clean, Plain } from "./plain.ts";

export type Kind = "screen" | "speaker" | "speaker group" | "unknown";
export type Device = {
  id: string;
  name: string;
  model: string;
  kind: Kind;
  address: string;
  port: number;
};
type Service = Omit<Device, "address"> & { host: string };

/** Runs dns-sd, which never ends by itself, until `enough` or the time is over. */
export type Ask = (
  args: string[],
  ms: number,
  enough?: (text: string) => boolean,
  signal?: AbortSignal,
) => Promise<string>;

const SEARCH_MS = 4000;
const ADDRESS_MS = 2000;

export const askDnsSd: Ask = async (args, ms, enough, signal) => {
  const program = Bun.which("dns-sd");
  if (!program) throw new Plain("Searching needs dns-sd, which comes with macOS.");
  const child = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), ms);
  // At once: this process may end right after, and dns-sd would go on searching.
  const end = () => child.kill();
  signal?.addEventListener("abort", end, { once: true });
  if (signal?.aborted) end();
  const decoder = new TextDecoder();
  let text = "";
  for await (const part of child.stdout) {
    text += decoder.decode(part, { stream: true });
    if (enough?.(text)) child.kill();
  }
  clearTimeout(timer);
  signal?.removeEventListener("abort", end);
  return text;
};

/** The bits of `ca`, as pychromecast has them (const.py, CastCapability). */
function kindOf(capabilities: string | undefined): Kind {
  const bits = Number(capabilities || NaN);
  if (!Number.isInteger(bits)) return "unknown";
  if (bits & 32) return "speaker group";
  if (bits & 1) return "screen";
  return bits & 4 ? "speaker" : "unknown";
}

/** `\"`, `\\` and bytes as `\` with three decimal digits. */
function unescape(text: string): string {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (const [, code, escaped, plain] of text.matchAll(/\\(\d{3})|\\(.)|([^\\]+)/gsu))
    bytes.push(...(code ? [Number(code)] : encoder.encode(escaped ?? plain)));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseServices(text: string): Service[] {
  const places = new Map<string, { host: string; port: number }>();
  const facts = new Map<string, Record<string, string>>();
  for (const line of text.split("\n")) {
    const found = /^(\S+)\._googlecast\._tcp\S*\s+(SRV|TXT)\s+(.*)$/.exec(line);
    if (!found) continue;
    const [, instance = "", type, rest = ""] = found;
    if (type === "SRV") {
      const [, , port, host] = rest.split(/\s+/);
      if (host) places.set(instance, { host, port: Number(port) });
    } else {
      const pairs = [...rest.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(([, pair = ""]) => {
        const [key = "", ...value] = unescape(pair).split("=");
        return [key, clean(value.join("="))];
      });
      facts.set(instance, Object.fromEntries(pairs));
    }
  }
  return [...places].map(([instance, place]) => {
    const { id, fn, md, ca } = facts.get(instance) ?? {};
    const name = fn || clean(unescape(instance));
    return { id: id || instance, name, model: md || "unknown", kind: kindOf(ca), ...place };
  });
}

export async function findDevices(ask: Ask = askDnsSd, signal?: AbortSignal): Promise<Device[]> {
  const services = parseServices(
    await ask(["-Z", "_googlecast._tcp", "local"], SEARCH_MS, undefined, signal),
  );
  const pattern = /\s(\d{1,3}(?:\.\d{1,3}){3})\s/;
  const hosts = [...new Set(services.map((service) => service.host))];
  const answers = hosts.map(async (host) => {
    const text = await ask(["-G", "v4", host], ADDRESS_MS, (text) => pattern.test(text), signal);
    return [host, pattern.exec(text)?.[1]] as const;
  });
  const addresses = new Map(await Promise.all(answers));
  return services
    .flatMap(({ host, ...service }) => {
      const address = addresses.get(host);
      return address ? [{ ...service, address }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The one device with this whole name or address. Never a guess. What was asked for isn't repeated:
 * by mistake it may be the link of a call.
 */
export function choose(devices: Device[], wanted: string): Device {
  const same = (text: string) => text.toLowerCase() === wanted.trim().toLowerCase();
  const fits = devices.filter((device) => same(device.name) || same(device.address));
  const [device] = fits;
  if (!device)
    throw new Plain(
      `No Cast device has the name given with --on. "list" shows the names. Nothing was done.`,
      2,
    );
  if (fits.length > 1)
    throw new Plain(
      `The name given with --on fits ${fits.length} devices. Nothing was done. Take the address instead.`,
      2,
    );
  return device;
}
