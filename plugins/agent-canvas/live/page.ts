// What every page does, whichever way it's connected: it joins the program's room and shows what that
// signs. It says nothing back but that it's there, what is open and which older canvas it wants, and
// stores nothing but what goes through a reload, see `kept.ts`.
import { MAX_PICTURE, pictureType, type Review } from "./review.ts";
import { keepAwake } from "./awake.ts";
import type { Names } from "./canvases.ts";
import { afterWaiting, type Kept, keepForReload, takeKept } from "./kept.ts";
import { listenForNumbers, openedView } from "./opened.ts";
import { showNames } from "./names.ts";
import { loadNewer, restart, watchForNewer } from "./newer.ts";
import { isCall, isOther, type Other, pageOf } from "./pages.ts";
import { ending, takeOver } from "./running.ts";
import { type Body, fromBase64, fromHash, isNonce, LEVEL, open, publicKey } from "./signed.ts";
import { isTooLong, offerPages, showReview } from "./view.ts";

/** The way to the program. */
export type PageLink = {
  /** "gone": there is no connection now. `text` says why, if that's known. */
  onState(
    handler: (state: "connecting" | "connected" | "quiet" | "gone", text?: string) => void,
  ): void;
  onFrame(handler: (frame: Record<string, unknown>) => void): void;
  send(frame: Record<string, unknown>): void;
  /** Tries again by itself until `close`. */
  connect(code: string): Promise<void>;
  close(): void;
};

const by = (id: string) => document.getElementById(id)!;
const pictures = new Map<string, string>();
/** Not in `index.html`: another frame would load the whole page anew and end the full screen. */
function namesPlace(): HTMLElement {
  const there = document.getElementById("names");
  if (there) return there;
  const made = Object.assign(document.createElement("nav"), { id: "names", hidden: true });
  by("view").before(made);
  return made;
}
const NO_NAMES: Names = { live: "", list: [], more: 0 };
/** So long an older canvas may take. */
const WANT_MS = 10_000;
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,/;

/** Only while nothing is shown. */
function nothing(text: string): void {
  by("view").hidden = true;
  by("nothing").hidden = false;
  by("nothing").textContent = text;
}

/** So long what was shown last stays, while the program or the page starts anew. */
const KEEP_MS = 30_000;
let waiting: ReturnType<typeof setTimeout> | undefined;

/** The last state stays, and a note slides down from the top. `late`: when nothing new has come. */
function refreshing(late: () => void): void {
  clearTimeout(waiting);
  by("toast").textContent = "Refreshing\u2026";
  by("toast").classList.add("on");
  waiting = setTimeout(() => (refreshed(), late()), KEEP_MS);
}

function refreshed(): void {
  clearTimeout(waiting);
  waiting = undefined;
  by("toast").classList.remove("on");
}

/** For a moment, but not in place of "Refreshing…". */
function note(text: string): void {
  if (ending.signal.aborted) return;
  if (waiting !== undefined) return void setTimeout(() => note(text), 1000);
  by("toast").textContent = text;
  by("toast").classList.add("on");
  setTimeout(() => {
    if (waiting === undefined && !ending.signal.aborted) by("toast").classList.remove("on");
  }, 8000);
}

const NOBODY = "Nobody is showing anything right now.";
const CONNECTED = "You're connected. Nothing is being shown right now.";
const LAST_STATE = "Not connected. This is the last state.";

const TOO_OLD = "There is something new that this page can't show. Please reload this page.";

/** Beside what is shown. */
const beside = (text: string) => void (by("link").textContent = text);

/** The link stays in the address, so that it can be copied or sent to another device. "broken":
 *  something stands behind the `#`, but not all of it. */
function takeLink(): ReturnType<typeof fromHash> | "broken" {
  // An earlier version took it out of the address and kept it only in the tab's history entry.
  const kept: unknown = (history.state as { live?: unknown } | null)?.live;
  if (!location.hash && typeof kept === "string") history.replaceState(null, "", kept);
  return location.hash ? (fromHash(location.hash) ?? "broken") : undefined;
}

/** Not shown before its bytes have been looked at. */
function keep(file: string, data: string): void {
  if (data.length > (MAX_PICTURE * 4) / 3 + 4) return;
  const type = pictureType(fromBase64(data));
  if (type) pictures.set(file, `data:${type};base64,${data}`);
}

/** What is on the screen now, for whoever comes after this program. */
let onScreen = (): Kept | undefined => undefined;

/** `before`: what the version before this one has shown. */
async function begin(connect: (page: string) => PageLink, before: Kept | undefined): Promise<void> {
  const { signal } = ending;
  const room = takeLink();
  if (!room || room === "broken")
    return nothing(
      [
        room ? "Part of the link is missing." : "To see something here, open the whole link.",
        "It has a long part after the #. Copy all of it, from your agent's message or from the address bar of a device where the page already shows something.",
      ].join("\n\n"),
    );
  const key = await publicKey(room.key);
  if (signal.aborted) return;
  const link = connect(`pg-${crypto.randomUUID()}`);
  signal.addEventListener("abort", () => link.close());
  let nonce = "";
  let last = 0;
  let connected = false;
  let shown = false;
  let latest: Review | undefined;
  let number = ""; // The one that is open on this page.
  let others: Other[] = [];
  let chosen = ""; // One of them, or what the agent shows. It stays until somebody chooses again.
  let called = 0; // Or until one is asked for by name, which counts for all pages.
  let long = false; // What was shown last was too long for this screen.
  let told = false; // The program of this connection has shown something.
  let own = false;
  let goodbye = false;
  let names = NO_NAMES;
  let older: Kept["older"]; // The older canvas that this page shows, until somebody chooses again.
  let wanted = ""; // Asked for, not here yet.
  let wanting: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener("abort", () => clearTimeout(wanting));

  const list = () => showNames(namesPlace(), names, older?.id ?? "", go);
  const wantNothing = () => {
    clearTimeout(wanting);
    wanted = "";
  };
  const focus = (one: string) =>
    by("view").querySelector<HTMLElement>(`[data-number="${one}"]`)?.focus({ preventScroll: true });
  const show = (review: Review, needs = 0): boolean => {
    if (older) {
      latest = review; // For later: what is new moves nobody who looks at an older one.
      return needs <= LEVEL;
    }
    by("view").hidden = false; // First, because it measures its place.
    const focused = (document.activeElement as HTMLElement | null)?.dataset.number;
    const page = pageOf(review, others, chosen);
    const opened = page.here ? undefined : openedView(review, number);
    if (!opened) number = ""; // The agent shows something else now.
    const why = showReview(by("view"), opened ?? page.review, (file) => pictures.get(file));
    if (why === undefined) offerPages(by("view"), page.tabs, choose);
    if (focused) focus(focused);
    by("view").hidden = why !== undefined && !shown;
    if (why !== undefined && !shown) nothing(TOO_OLD);
    else by("nothing").hidden = shown = true;
    if (why === undefined) latest = review;
    return why === undefined && needs <= LEVEL;
  };
  const closeNumber = () => {
    if (number) link.send({ v: 1, type: "live.closed", number });
    number = "";
  };
  const showOlder = (one: NonNullable<Kept["older"]>): boolean => {
    by("view").hidden = false;
    const why = showReview(by("view"), one.review, (file) => pictures.get(file));
    by("view").hidden = why !== undefined && !shown;
    if (why !== undefined) return false;
    offerPages(by("view"), [], choose);
    by("nothing").hidden = shown = true;
    older = one;
    return true;
  };
  /** Back to what everybody sees now. */
  const toNow = () => {
    wantNothing();
    if (!older) return;
    older = undefined;
    if (latest) show(latest);
    list();
  };
  /** An older canvas on this page alone; "" is the one of now. */
  function go(id: string): void {
    if (id && !connected) return beside("Not connected. Only what is here can be shown.");
    beside("");
    if (!id) return toNow();
    wantNothing();
    wanted = id;
    link.send({ v: 1, type: "live.want", id });
    beside("Opening it");
    wanting = setTimeout(() => {
      wantNothing();
      beside("It didn't come. Try it again.");
    }, WANT_MS);
  }
  function choose(name: string): void {
    if (name === chosen) return;
    closeNumber();
    chosen = name;
    if (latest) show(latest);
  }
  const empty = (text: string) => {
    shown = false;
    latest = undefined;
    number = "";
    older = undefined;
    names = NO_NAMES;
    wantNothing();
    list();
    beside("");
    nothing(text);
  };
  /** Decided at the end: until then the connection may have come back, or gone. */
  const late = () => {
    const what = afterWaiting({ connected, own, goodbye });
    if (what === "last state") beside(LAST_STATE);
    else empty(what === "connected" ? CONNECTED : NOBODY);
  };

  const taken = (body: Body) => {
    last = body.n;
    if (body.type === "picture") return keep(body.file, body.data);
    if (body.type === "pages") {
      others = body.pages.filter(isOther);
      if (isCall(body.call) && body.call.id > called) {
        called = body.call.id;
        toNow();
        choose(body.call.name);
      }
      return; // What is shown comes right after it.
    }
    if (body.type === "names") {
      names = body;
      if (older?.id === names.live) toNow(); // It's what everybody sees now.
      return list();
    }
    if (body.type === "kept") {
      if (body.id !== wanted) return; // Chosen anew in the meantime.
      wantNothing();
      if (!body.review) return beside("This canvas can't be shown any more");
      if (body.id === names.live) return go("");
      closeNumber();
      const { id, review } = body;
      beside(showOlder({ id, review }) ? "" : "This canvas can't be shown");
      return list();
    }
    if (body.type === "nothing") {
      // It may only be starting anew, and until then the last state is better than none.
      goodbye = true;
      if (shown && !body.now) return waiting === undefined ? refreshing(late) : undefined;
      refreshed();
      return empty(body.now ? NOBODY : CONNECTED);
    }
    if (body.type !== "show") return;
    refreshed();
    [own, goodbye] = [true, false];
    const first = !told;
    told = true;
    const right = show(body.review, body.needs);
    if (first && number) link.send({ v: 1, type: "live.opened", number, again: true });
    if (!right) loadNewer();
    if (right && !number && !chosen && !older) {
      const before = long;
      long = isTooLong(by("view"));
      const [width, height] = [innerWidth, innerHeight];
      const type = long ? "live.long" : "live.fits";
      if (long || before) link.send({ v: 1, type, n: last, width, height });
    }
    if (shown && !wanted)
      beside(!right ? TOO_OLD : body.late && !older ? "Nothing new comes at the moment" : "");
  };

  listenForNumbers(
    by("view"),
    () => number !== "",
    (one) => {
      if (!latest || chosen || older) return; // Only the agent's list tells the agent something.
      const before = number;
      number = one;
      show(latest);
      if (number) link.send({ v: 1, type: "live.opened", number });
      else {
        focus(before);
        link.send({ v: 1, type: "live.closed", number: before });
      }
    },
  );

  const kept = before ?? takeKept(room.key);
  try {
    for (const [file, src] of kept?.pictures ?? []) if (PICTURE.test(src)) pictures.set(file, src);
    if (kept && typeof kept.number === "string") number = kept.number;
    if (kept && typeof kept.page === "string") chosen = kept.page;
    if (typeof kept?.called === "number") called = kept.called;
    if (kept) others = (kept.others ?? []).filter(isOther);
    if (kept) show(kept.review);
    if (kept?.names) names = kept.names;
    if (kept?.older) showOlder(kept.older);
    if (names.list.length > 0) list();
    if (shown) refreshing(late);
  } catch {
    empty(""); // Another page of this address may have written it.
  }
  if (!shown) nothing("Connecting");
  onScreen = () => {
    if (!latest) return undefined;
    const shownNow = [latest, older?.review].flatMap((one) => one?.pictures?.items ?? []);
    const files = new Set(shownNow.map((one) => one.file));
    return {
      review: latest,
      pictures: [...pictures].filter(([file]) => files.has(file)),
      number,
      page: chosen,
      others,
      called,
      names,
      older,
    };
  };
  const leave = () => {
    const last = onScreen();
    if (last) keepForReload(room.key, last);
  };
  addEventListener("pagehide", leave, { signal });

  // One after the other: checking a large picture takes longer than what comes after it.
  let turn = Promise.resolve();
  link.onFrame((frame) => {
    if (frame.type !== "live.signed") return;
    turn = turn
      .then(async () => {
        const body = await open(key, nonce, last, frame);
        if (body && !signal.aborted) taken(body);
      })
      .catch((error) => console.warn("Not shown:", error instanceof Error ? error.message : ""));
  });
  link.onState((state, why) => {
    if (signal.aborted) return;
    if (state === "connected") {
      if (connected) return beside("");
      connected = true;
      nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((one) => one.toString(16).padStart(2, "0"))
        .join("");
      last = 0;
      told = false;
      if (isNonce(nonce)) link.send({ v: 1, type: "live.hello", nonce });
      if (!shown) return nothing(CONNECTED);
      // From here on the program has its whole time to send something.
      beside("");
      return refreshing(late);
    }
    if (state === "quiet") return beside("The connection is quiet");
    const was = connected;
    connected = false;
    if (wanted) beside("");
    wantNothing();
    const text = why || `${NOBODY} Waiting.`;
    // Only when it breaks off, not with every try after that.
    if (shown) return was && waiting === undefined ? refreshing(late) : undefined;
    nothing(state === "connecting" ? "Connecting" : text);
  });
  addEventListener("pagehide", () => link.close(), { signal });
  await link.connect(room.code);
}

export function run(connect: (page: string) => PageLink): void {
  const swapped = window.agentCanvas !== undefined;
  const before = takeOver(() => {
    clearTimeout(waiting);
    return onScreen();
  });
  const { signal } = ending;
  // Coming back through the history shows the page as it was, with its connection closed.
  addEventListener(
    "pageshow",
    (event) => (event as PageTransitionEvent).persisted && location.reload(),
    { signal },
  );
  addEventListener("hashchange", () => location.reload(), { signal });
  watchForNewer();
  keepAwake(() => note("This screen may turn off: the browser doesn't let the page keep it on."));
  begin(connect, before).catch(() => {
    nothing("This page can't connect in this browser.");
    if (swapped) restart(); // It could before, so a new version is to blame.
  });
}
