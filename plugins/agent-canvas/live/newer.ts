// A page that stays open for days would go on showing things the old way, or not at all. So it looks now
// and then whether a newer version is online, and puts it in the place of the one that runs.
import { ending } from "./running.ts";

const EVERY_MS = 10_000;
/** Before this the whole page isn't loaded again, and a version that failed isn't tried again. */
const AGAIN_MS = 10 * 60_000;
/** While a new version is on its way, the old and the new one may come in turns. So one that was left is
 *  taken again only when it alone was online so many times in a row: then somebody has gone back to it. */
const IN_A_ROW = 6;

/** `version` stands for program and styles together, `frame` for the page around them. */
export type Version = { version: string; frame: string };

export function versionIn(html: string): Version | undefined {
  const [, frame] = /<html [^>]*data-frame="([0-9a-f]{12})"/.exec(html) ?? [];
  const [, style] = /href="style\.css\?v=([0-9a-f]{12})"/.exec(html) ?? [];
  const [, version] = /src="app\.js\?v=([0-9a-f]{12})"/.exec(html) ?? [];
  return frame && version && version === style ? { version, frame } : undefined;
}

/** Only program and styles can be swapped while the page stays; another frame needs the whole page. */
export function whatToDo(
  mine: Version,
  online: Version | undefined,
  seen: {
    left: Record<string, number>;
    failed: Record<string, number>;
    inARow: number;
    loaded: number;
  },
  now: number,
): "stay" | "swap" | "reload" {
  if (!online || (online.version === mine.version && online.frame === mine.frame)) return "stay";
  const recently = (when = 0) => now - when < AGAIN_MS;
  if (recently(seen.failed[online.version])) return "stay";
  if (recently(seen.left[online.version]) && seen.inARow < IN_A_ROW) return "stay";
  if (online.frame === mine.frame) return "swap";
  return recently(seen.loaded) ? "stay" : "reload";
}

const mark = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((one) => one.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);

let restarting = false;
/** Loads the whole page anew, but not in circles: at once, or ten minutes after the last time. This ends
 *  the full screen. Only while the page can be reached: on a browser's error page nothing tries again. */
export function restart(): void {
  if (restarting) return;
  restarting = true;
  const running = window.agentCanvas;
  const { loaded = 0 } = (history.state as { loaded?: number } | null) ?? {};
  const load = async () => {
    if (window.agentCanvas !== running) return; // A newer one is there by now.
    const there = await fetch(location.pathname, { cache: "no-store", credentials: "omit" }).then(
      ({ ok }) => ok,
      () => false,
    );
    if (!there) return void setTimeout(() => void load(), EVERY_MS);
    history.replaceState({ loaded: Date.now() }, "");
    location.reload();
  };
  setTimeout(() => void load(), Math.max(0, loaded + AGAIN_MS - Date.now()));
}

async function swap(version: string): Promise<void> {
  // An address of its own each time: a program that has run once before wouldn't start again.
  const time = Date.now();
  const address = (name: string) => new URL(`${name}?v=${version}&t=${time}`, location.href).href;
  const get = async (name: string) => {
    const answer = await fetch(address(name), { credentials: "omit" });
    if (!answer.ok) throw new Error(`${name} isn't there`);
    return answer.text();
  };
  // While a version is being put online, one may be new and the other one old.
  const [program, styles] = await Promise.all([get("app.js"), get("style.css")]);
  if ((await mark(program + styles)) !== version) throw new Error("they don't belong together");
  const before = document.querySelectorAll('link[rel="stylesheet"]');
  const style = document.createElement("link");
  const there = new Promise((right, wrong) => ([style.onload, style.onerror] = [right, wrong]));
  Object.assign(style, { rel: "stylesheet", media: "not all", href: address("style.css") });
  document.head.append(style);
  const running = window.agentCanvas!;
  try {
    await there;
    if (ending.signal.aborted) throw new Error("another one was faster");
    // It takes over as soon as it runs. If it can't even start, this one just goes on.
    await import(address("app.js"));
    if (window.agentCanvas === running) throw new Error("it didn't start");
  } catch (error) {
    // It ended this one and then failed itself: nobody runs any more.
    if (window.agentCanvas !== running) restart();
    else style.remove();
    throw error;
  }
  style.media = "all";
  for (const one of before) one.remove();
  window.agentCanvas!.left[running.version] = Date.now();
  window.agentCanvas!.version = version;
}

/** So often a version is tried when it can't be loaded or doesn't start; then not for a while. */
const TRIES = 6;
const tries: Record<string, number> = {};
const failed: Record<string, number> = {};
let last = { version: "", inARow: 0 };
let looking = false;
async function look(): Promise<void> {
  const running = window.agentCanvas;
  if (looking || !running || document.hidden) return;
  looking = true;
  try {
    const frame = document.documentElement.dataset.frame ?? "";
    running.version ||= new URL(
      document.querySelector<HTMLScriptElement>("script[src]")!.src,
    ).searchParams.get("v")!;
    // The number at the end keeps a cache on the way from answering with an old one.
    const answer = await fetch(`${location.pathname}?n=${Date.now()}`, {
      ...{ cache: "no-store", credentials: "omit" },
    });
    const online = answer.ok ? versionIn(await answer.text()) : undefined;
    const { loaded = 0 } = (history.state as { loaded?: number } | null) ?? {};
    const mine = { version: running.version, frame };
    const version = online?.version ?? "";
    last = { version, inARow: version === last.version ? last.inARow + 1 : 1 };
    const seen = { left: running.left, failed, inARow: last.inARow, loaded };
    const what = whatToDo(mine, online, seen, Date.now());
    if (what === "reload") restart();
    if (what !== "swap") return;
    tries[version] = (tries[version] ?? 0) + 1;
    if (tries[version] % TRIES === 0) failed[version] = Date.now();
    await swap(version);
  } finally {
    looking = false;
  }
}

/** Without a connection there is nothing to compare with; the next look comes by itself. */
export const loadNewer = () => void look().catch(() => {});

export function watchForNewer(): void {
  const { signal } = ending;
  const timer = setInterval(loadNewer, EVERY_MS);
  signal.addEventListener("abort", () => clearInterval(timer));
  document.addEventListener("visibilitychange", loadNewer, { signal });
}
