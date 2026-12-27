// What the browser knows about the connection, for the debug window. No address leaves this file.

export interface LinkNumbers {
  /** Left out when the browser doesn't give away enough to tell. */
  route?: "same network" | "internet";
  /** From here to the Mac and back. */
  delayMs?: number;
  /** Rises with each measurement of the delay. */
  measured: number;
  /** Bytes of all frames over this connection; sound is by far the most of it. */
  sent: number;
  received: number;
}

type Stat = Record<string, unknown> & { type: string };
type Stats = { forEach(use: (stat: Stat) => void): void };

const number = (value: unknown) => (typeof value === "number" ? value : 0);

export function readNumbers(stats: Stats): LinkNumbers {
  const all = new Map<unknown, Stat>();
  stats.forEach((stat) => all.set(stat.id, stat));
  const list = [...all.values()];
  const chosen = list.find((stat) => stat.type === "transport")?.selectedCandidatePairId;
  const pair =
    all.get(chosen) ??
    // Firefox has no "transport".
    list.find((stat) => stat.type === "candidate-pair" && (stat.selected || stat.nominated));
  const pipe = list.find((stat) => stat.type === "data-channel");
  const route = pair && routeOf(all.get(pair.localCandidateId), all.get(pair.remoteCandidateId));
  const delay = pair?.currentRoundTripTime;
  return {
    ...(route ? { route } : {}),
    ...(typeof delay === "number" ? { delayMs: delay * 1000 } : {}),
    measured: number(pair?.responsesReceived),
    sent: number(pipe?.bytesSent),
    received: number(pipe?.bytesReceived),
  };
}

const PRIVATE =
  /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe[89ab]|f[cd]|.*\.local$)/i;

const addressOf = (side?: Stat) => String(side?.address ?? side?.ip ?? "").replace(/^\[|\]$/g, "");

/** Two devices in one network can also use public IPv6 addresses. Then the first half is equal. */
function routeOf(local?: Stat, remote?: Stat): LinkNumbers["route"] {
  const kinds = [local?.candidateType, remote?.candidateType];
  const [here, there] = [addressOf(local), addressOf(remote)];
  if (PRIVATE.test(there)) return "same network";
  if (kinds.includes("relay") || kinds.includes("srflx")) return "internet";
  if (!there.includes(":")) return there ? "internet" : undefined;
  if (!here.includes(":")) return undefined;
  return networkOf(here) === networkOf(there) ? "same network" : "internet";
}

/** The first 64 bits. */
function networkOf(address: string): string {
  const [before = "", after = ""] = address.toLowerCase().split("::");
  const [first, last] = [before, after].map((part) => (part ? part.split(":") : []));
  const zeros = address.includes("::") ? 8 - first!.length - last!.length : 0;
  const groups = [...first!, ...Array<string>(Math.max(0, zeros)).fill("0"), ...last!];
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16))
    .join(":");
}
