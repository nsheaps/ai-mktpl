// The page has another address of the same site now: `version.json` beside the
// old one names it. The page says so and goes there, but never by itself during a call.
//
// Only a path is taken, so the call's code can't get to another site, and what the browser keeps
// for this one (name, settings, text, permissions) is there as well.

import { get, setText } from "./dom.ts";
import { MOVE } from "./notices.ts";
import type { Timing } from "./update.ts";

/** So long the new address has to answer. */
const WAIT_MS = 3_000;

export type ForwardHooks = {
  inCall(): boolean;
  /** Nobody is speaking or holding the button. */
  isQuiet(): boolean;
  /** What only this open page has, and would be lost. */
  textStays(): boolean;
  soundStays(): boolean;
  /** Asks the hub whether it has everything said until now. */
  hubHasAll(): Promise<boolean>;
  /** Leaves the call, and puts what the form has into the address. */
  leave(): Promise<void>;
};

/** A path such as `/new/page/`, and not the one this page is at. */
export function pathOf(text: unknown, page: { pathname: string }): string {
  if (typeof text !== "string" || !/^(\/[\w-]+)+\/$/.test(text)) return "";
  return page.pathname.replace(/[^/]*$/, "") === text ? "" : text;
}

export function watchForNewAddress(hooks: ForwardHooks, timing: Timing): void {
  const window = get<HTMLDialogElement>("move");
  const go = get("move-go");
  const stay = get("move-stay");
  let busy = false;
  let opened = false;
  /** Asked no more: in this page, or until the call is over. */
  let stays = false;
  let later = false;
  let typedAt = -Infinity;
  document.addEventListener("input", () => (typedAt = performance.now()), { capture: true });
  // Nobody shall write into a window that opens under their hands.
  const canOpen = () =>
    !document.hidden &&
    !document.querySelector("dialog[open]") &&
    performance.now() - typedAt >= timing.quiet &&
    (!hooks.inCall() || hooks.isQuiet());
  const answered = () => stays || (later && hooks.inCall());

  async function check(): Promise<void> {
    if (busy || document.hidden || answered()) return;
    busy = true;
    try {
      const to = await newPath();
      while (to && !document.hidden && !answered() && !canOpen()) await wait(timing.quiet / 5);
      if (to && !answered() && canOpen()) await ask(to);
    } catch {
      // No network, or half a file: the next look decides.
    } finally {
      busy = false;
      if (opened) window.close();
      opened = false;
    }
  }

  async function ask(to: string): Promise<void> {
    // What was pressed last counts, also while the page waits for an answer.
    let last: "go" | "stay" | undefined;
    const pressed = () => last;
    let sure = false;
    go.onclick = () => (last = "go");
    stay.onclick = () => (last = "stay");
    window.oncancel = (event) => {
      event.preventDefault();
      last = "stay";
    };
    setText(get("move-title"), MOVE.page);
    setText(get("move-host"), location.host);
    setText(get("move-path"), to);
    const step = Math.min(200, timing.countdown / 4);
    let left = timing.countdown;
    for (;;) {
      const inCall = hooks.inCall();
      const why = inCall ? (sure ? MOVE.lost : "") : holds();
      const against = inCall || (why !== "" && why !== MOVE.hidden);
      go.classList.toggle("primary", !against);
      stay.classList.toggle("primary", against);
      setText(stay, inCall ? "Later" : "Stay here");
      left = why || inCall ? timing.countdown : left - step;
      const when = inCall ? MOVE.inCall : MOVE.countdown(Math.max(1, Math.ceil(left / 1_000)));
      setText(get("move-when"), `${why || when} ${MOVE.pressCall}`);
      setText(get("move-stays"), inCall ? MOVE.laterStays : MOVE.pageStays);
      if (!opened) window.showModal();
      opened = true;
      if (pressed() === "stay") {
        if (inCall) later = true;
        else stays = true;
        return;
      }
      if (pressed() === "go" || left <= 0) {
        // Something said may not have arrived yet. The second press goes all the same.
        const hasAll = !inCall || sure || (await hooks.hubHasAll());
        const isGone = hasAll && !(await isThere(to));
        if (pressed() === "stay") continue;
        if (isGone) return; // Later again.
        if (hasAll) break;
        sure = true;
        last = undefined;
      }
      await wait(step);
    }
    go.onclick = stay.onclick = window.oncancel = (event) => event.preventDefault(); // Decided.
    await hooks.leave();
    // Not a step in the history: "back" would only lead here again.
    location.replace(to + location.search + location.hash);
    await new Promise(() => {}); // The page is on its way.
  }

  /** Why the countdown stands still. */
  function holds(): string {
    if (document.hidden) return MOVE.hidden;
    if (hooks.soundStays()) return MOVE.lost;
    return hooks.textStays() ? MOVE.text : "";
  }

  setInterval(() => void check(), timing.check);
  document.addEventListener("visibilitychange", () => void check());
  let was = hooks.inCall();
  new MutationObserver(() => {
    if (was === hooks.inCall()) return;
    was = !was;
    later = false;
    if (!was) void check();
  }).observe(get("join"), { attributeFilter: ["hidden"] });
  void check();
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const load = (file: string) =>
  fetch(file, {
    cache: "no-store",
    redirect: "error", // It could lead to another site, and the code would follow.
    signal: AbortSignal.timeout(WAIT_MS),
  });
const about = async (path: string) =>
  (await (await load(`${path}version.json?at=${Date.now()}`)).json()) as {
    version?: unknown;
    movedTo?: unknown;
  };

async function newPath(): Promise<string> {
  const to = pathOf((await about("")).movedTo, location);
  return to && (await isThere(to)) ? to : "";
}

/** The page itself, and not one that leads on as well: two could send the user to and fro. The code
 *  isn't in this question. */
async function isThere(to: string): Promise<boolean> {
  try {
    const { version, movedTo } = await about(to);
    if (typeof version !== "string" || movedTo !== undefined) return false;
    const page = new DOMParser().parseFromString(await (await load(to)).text(), "text/html");
    return page.querySelector('meta[name="page-version"]') !== null;
  } catch {
    return false;
  }
}
