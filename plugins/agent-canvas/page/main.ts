// The page: gets the code of its room, joins it over the link of Agent Comms, shows the tasks and
// says what was chosen. It holds nothing secret and stores nothing, so it can be public.
import {
  createLink,
  type Link,
  type LinkInfo,
  type LinkState,
} from "../agent-comms/link/browser/index";
import type { FromPage, Room, Stage, ToPage } from "../src/messages.ts";
import { isCastDevice, startReceiver } from "./receiver.ts";
import { View } from "./view.ts";

/** So long for a direct connection, then the tasks come over Cast. The page goes on trying. */
const DIRECT_MS = 30_000;

/** Served by the program itself. */
const onMac = location.hostname === "127.0.0.1";
const HEADERS = { "x-agent-canvas": "1" };

const started = performance.now();
const view = new View(choose);
/** What the Mac hasn't heard yet. */
let stages: FromPage[] = [];
let link: Link | undefined;
let direct = false;
let overCast = false;
let toCast: ((message: FromPage) => void) | undefined;
let updated = "";

/** The link first; over Cast only if there is none. */
function send(message: FromPage): boolean {
  if (direct && link?.send(message)) return true;
  if (!toCast || !link) return false;
  toCast(message);
  return true;
}

function stage(stage: Stage, detail?: string): void {
  const ms = Math.round(performance.now() - started);
  stages.push({ v: 1, type: "canvas.stage", stage, ms, ...(detail && { detail }) });
  stages = stages.filter((one) => !tell(one) && !send(one));
}

/** Without a connection the session can still hear how far the page is, if it runs on the Mac. */
function tell(message: FromPage): boolean {
  if (!onMac) return false;
  fetch("stage", { method: "POST", headers: HEADERS, body: JSON.stringify(message) }).catch(
    () => {},
  );
  return true;
}

function problem(text: string): void {
  stage("problem", text);
  if (!overCast) view.status(text, "problem");
}

function choose(number: number): void {
  const sent = send({ v: 1, type: "canvas.chosen", number });
  view.notice(sent ? `Sending #${number}` : `#${number} was not sent: no connection`);
}

function live(): void {
  const way = direct ? "Live" : "Live over Cast (stopgap)";
  view.status(updated ? `${way}, last change ${updated}` : way, "live");
}

function received(message: ToPage): void {
  if (message.type === "canvas.taken") return view.notice(`You chose #${message.number}`);
  if (message.type !== "canvas.tasks") return;
  view.show(message);
  updated = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  live();
  const chrome = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]);
  // After it was drawn. A hidden page isn't drawn, and then this isn't said.
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      send({
        v: 1,
        type: "canvas.shown",
        revision: message.revision,
        width: innerWidth,
        height: innerHeight,
        ratio: devicePixelRatio,
        ...(chrome && { chrome }),
      }),
    ),
  );
}

function changed(state: LinkState, info?: LinkInfo): void {
  direct = state === "connected" || state === "quiet";
  if (state === "connected") {
    if (overCast) toCast?.({ v: 1, type: "canvas.over-cast", on: false });
    overCast = false;
    stage("connected");
    return live();
  }
  if (state === "quiet") return view.status("The connection is quiet", "waiting");
  if (info?.text || info?.code) return problem(info.text || `No connection: ${info.code}`);
  if (state === "searching" || state === "connecting") stage(state);
  if (overCast) return;
  view.status(updated ? `Not connected, last change ${updated}` : "Connecting", "waiting");
}

async function join({ code, brokers, stun }: Room): Promise<void> {
  if (link) return;
  link = createLink({ page: `pg-${crypto.randomUUID()}`, brokers, stun });
  stage("code");
  link.on("state", changed);
  link.on("frame", (frame) => received(frame as ToPage));
  setTimeout(() => {
    if (direct || !toCast) return;
    overCast = true;
    stage("over-cast");
    toCast({ v: 1, type: "canvas.over-cast", on: true });
  }, DIRECT_MS);
  // Takes 128 MiB for a moment, which an old device may not have.
  await link.connect(code);
  stage("keys");
}

const failed = (error: unknown) =>
  problem(error instanceof Error ? error.message : "Something unexpected happened");

async function begin(): Promise<void> {
  stage("page");
  if (isCastDevice()) {
    view.status("Waiting for the Mac", "waiting");
    toCast = await startReceiver({
      ready: () => stage("receiver"),
      message: (message) => {
        if (message.type === "canvas.room") join(message).catch(failed);
        else received(message);
      },
    });
    return;
  }
  // Only the page that the program on this Mac serves can get the code from it.
  const answer = onMac && (await fetch("room", { method: "POST", headers: HEADERS }));
  if (answer && answer.ok) return join(await answer.json());
  view.waiting("A session opens this page on a TV. By itself it shows nothing.");
  view.status("No session", "waiting");
}

addEventListener("pagehide", () => void link?.close());
begin().catch(failed);
