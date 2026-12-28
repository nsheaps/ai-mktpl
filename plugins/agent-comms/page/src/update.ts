// Brings the page up to date by itself, in a quiet moment. If the user has switched that
// off, it only says after the call that there is a new version.

import { get, setText } from "./dom.ts";
import { oldSettings } from "./old-page.ts";
import { loadSettings, saveSettings, saveTried, triedVersion } from "./storage.ts";
import { VERSION } from "./version.ts";
import { showCode, showTask, taskInHash } from "./view-address.ts";

export type Timing = { check: number; countdown: number; quiet: number };
export const TIMING: Timing = {
  check: 300_000,
  countdown: 10_000,
  quiet: 5_000,
};

/** So long the page says that it could not reload. */
const REFUSED_MS = 5_000;

export type UpdateHooks = {
  allowed(): boolean;
  /** When somebody last spoke; now, if somebody is speaking. */
  lastSpeech(): number;
  halfWritten(): boolean;
  /** The page isn't in the call, perhaps because it is too old for it. */
  isOutside(): boolean;
  /** All sound from before that time has its result, and nothing loud waits for one. */
  settled(before: number): boolean;
  /** It hears sound and can't tell whether it is words: the user decides. */
  mayBeSpeaking(): boolean;
  /** Asks the hub whether it has everything said until now. */
  hubHasAll(): Promise<boolean>;
  reload(): void;
};

export function watchForUpdates(hooks: UpdateHooks, timing: Timing = TIMING): void {
  const bar = get("update");
  let busy = false;
  let cancelled = "";
  let wanted = false;
  const now = get("update-now");
  now.onclick = () => (wanted = true);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  // After a reload in the background the browser may hold sound and microphone back.
  const hidden = () => document.visibilityState === "hidden";
  const step = Math.min(200, timing.countdown / 4);
  // Not `#call`: with a chat that stays after hanging up.
  const inCall = () => get("join").hidden;

  /** `atOnce`: the page was just opened, perhaps an old one from a cache, and nobody has used it. */
  async function check(atOnce = false): Promise<void> {
    if (busy || hidden() || (inCall() && !hooks.allowed())) return;
    busy = true;
    try {
      const version = await newVersion();
      if (version && version !== cancelled && version !== triedVersion()) {
        await (hooks.allowed() ? update(version, atOnce && !inCall()) : tell(version));
      }
    } catch {
      // No network, or half a file: the next look decides.
    } finally {
      busy = false;
      bar.hidden = true;
      wanted = false;
    }
  }

  function show(version: string, text: string): void {
    get("update-cancel").onclick = () => {
      cancelled = version;
      bar.hidden = true;
    };
    // In the call it lies above the transcript, where it moves neither Mute nor the text field.
    const talk = get("talk");
    // While the page waits for its place, there is no transcript.
    const place = get("side").hidden ? document.querySelector("header")! : undefined;
    if (place && bar.previousElementSibling !== place) place.after(bar);
    if (!place && bar.parentElement !== talk) talk.prepend(bar);
    setText(get("update-text"), `New version ${version}. ${text}`.trim());
    bar.hidden = false;
  }

  function reload(version: string): void {
    if (!inCall()) keepForm();
    saveTried(version);
    hooks.reload();
  }

  /** Updating by itself is off: it stands there until the user decides or calls. */
  async function tell(version: string): Promise<void> {
    while (cancelled !== version && !inCall() && !hooks.allowed()) {
      if (wanted) return reload(version);
      show(version, "");
      await wait(step);
    }
  }

  async function update(version: string, atOnce: boolean): Promise<void> {
    const stop = () => cancelled === version || !hooks.allowed();
    /** Written text is kept through a reload. What was said is safe once the hub has it. */
    let refused = 0;
    const byHand = async () => {
      if (!wanted) return false;
      wanted = false;
      if (!inCall()) return true;
      show(version, "Asking the Mac whether it has everything…");
      if ((await hooks.hubHasAll()) || hooks.settled(Date.now())) return true;
      refused = Date.now();
      return false;
    };
    const saysRefused = () => {
      if (Date.now() - refused > REFUSED_MS) return false;
      show(version, "It can't reload now: the Mac doesn't answer. Nothing is lost.");
      return true;
    };
    for (
      const end = Date.now() + (atOnce ? 0 : timing.countdown);
      Date.now() < end;
      await wait(step)
    ) {
      if (stop()) return;
      if (await byHand()) return reload(version);
      const seconds = Math.max(1, Math.ceil((end - Date.now()) / 1000));
      if (!saysRefused()) show(version, `Reloading in ${seconds} s.`);
    }
    const quiet = () => !hooks.halfWritten() && Date.now() - hooks.lastSpeech() >= timing.quiet;
    // The microphone stays on, so the newest silence never has its result yet; older sound must.
    const calm = () => !hidden() && quiet() && hooks.settled(Date.now() - timing.quiet);
    while (!(await byHand()) && !calm()) {
      if (stop()) return;
      if (!saysRefused()) {
        show(
          version,
          hooks.mayBeSpeaking()
            ? "It waits because the page hears sound."
            : "Reloading at the next quiet moment.",
        );
      }
      await wait(step);
    }
    if (stop()) return;
    reload(version);
  }

  setInterval(() => void check(), timing.check);
  // More often as long as it doesn't get in.
  setInterval(() => hooks.isOutside() && void check(), timing.check / 5);
  void check(true);
  // After the call it can be said.
  let was = inCall();
  new MutationObserver(() => {
    if (was === inCall()) return; // It was only set to the same again.
    was = !was;
    if (!was) void check();
    else if (!hooks.allowed()) bar.hidden = true;
  }).observe(get("join"), { attributeFilter: ["hidden"] });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check();
  });
}

/** What is typed into the form comes back: the code is never stored, so it goes into the address. */
export function keepForm(): void {
  const code = get<HTMLInputElement>("code").value.trim();
  // A code that came with a link is in the address already, and the warning about it stays.
  const task = taskInHash(location.hash);
  if (get("from-link").hidden) showCode(code);
  if (task) showTask(task);
  saveSettings({
    ...loadSettings(oldSettings()),
    name: get<HTMLInputElement>("name").value.trim(),
  });
}

/** Only if the page itself is there in the new version: a cache may still hold the old one. */
async function newVersion(): Promise<string | undefined> {
  const get = (file: string) => fetch(file, { cache: "no-store" });
  const { version } = await (await get(`version.json?at=${Date.now()}`)).json();
  if (typeof version !== "string" || version === VERSION) return undefined;
  const html = await (await fetch(location.pathname, { cache: "reload" })).text();
  const page = new DOMParser().parseFromString(html, "text/html");
  const found = page.querySelector<HTMLMetaElement>('meta[name="page-version"]')?.content;
  return found === version ? version : undefined;
}
