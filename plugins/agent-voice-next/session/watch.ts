/**
 * The watcher. Claude Code runs it as a plugin monitor: what it prints reaches the session by itself.
 *
 * Claude Code does not start a monitor again, so this one never ends while its session lives. It does
 * end with the session, also when that was killed: otherwise it would take words nobody reads.
 */
import { claudePid } from "./claude-pid.ts";
import { doubtOf, type Told } from "./doubt.ts";
import {
  commentLines,
  helloLine,
  hereLines,
  micLine,
  missingLine,
  noteLine,
  noToolsLine,
  quietLine,
  tagOf,
} from "./format.ts";
import { HubClient, type Frame } from "./hub-client.ts";
import { Printer } from "./printer.ts";
import { Receipts, type Receipt } from "./receipts.ts";
import { RestartNotice } from "./restart-notice.ts";
import { SessionLog } from "./session-log.ts";
import { alive, readAll, sessionFile, type Ev } from "./store.ts";
import { foldTasks } from "./tasks.ts";
import { inMessages, restLine, turnMessage } from "./turn.ts";
import { VERSION } from "./version.ts";

delete process.env.AGENT_VOICE_CODE;
process.on("uncaughtException", () => {});
process.on("unhandledRejection", () => {});

const claude = claudePid();
const log = new SessionLog(claude);
const receipts = new Receipts();
/**
 * Words that were not printed whole. When a turn has passed without the rest being
 * fetched, the session is reminded once, and from then on they count like all others. Else one that
 * nobody fetches would stay unread for good, and a planned restart waits for unread words.
 */
const unfetched = new Receipts();
const reminders = new Map<string, string>();
const keyOf = (r: Receipt) => `${r.call}#${r.seq}`;
function remind(e: Ev) {
  if (e.ev !== "prompt" && e.ev !== "stop") return; // an answer alone may come before the fetching
  const due = new Map<string, Receipt[]>();
  for (const r of unfetched.event(e)) {
    const line = reminders.get(keyOf(r));
    reminders.delete(keyOf(r));
    if (line && receipts.status(r) !== "done") due.set(line, [...(due.get(line) ?? []), r]);
  }
  for (const [line, all] of due) print([line], () => all.forEach((r) => receipts.printed(r)));
}
const hubMissing = Number(process.env.AGENT_VOICE_HUB_MISSING_MS) || 60_000;

let call: string | undefined;
let here: boolean | undefined;
let everHere = false;
/** The last number printed in this call. */
let last = 0;
let leaving: ReturnType<typeof setTimeout> | undefined;
let mic: string | undefined;
let downSince: number | undefined;
let toldDown = false;
/** What the session knows about replies that were perhaps not heard. */
let toldDoubt: Told = {};
/** Pieces of a turn whose last one isn't here yet: the session must not begin to answer the first. */
let pieces: Frame[] = [];
/** The rest follows at once. If it doesn't, as with a full disk, part of the turn is better than none. */
const restMissing = Number(process.env.AGENT_VOICE_REST_MISSING_MS) || 5000;
let rest: ReturnType<typeof setTimeout> | undefined;

const printer = new Printer();
const print = (lines: string[], done?: () => void) => printer.print(lines, done);
/** Nothing that happens before they are printed shows that they were read. */
const NOT_YET = Infinity;
/** Numbers count for each call by itself, so a receipt goes only to the call it belongs to. */
function ack(r: Receipt) {
  const sent = r.call === call && hub.send({ type: "ack", call: r.call, seq: r.seq });
  if (!sent) owed.push(r);
}
/** Receipts that fell due while there was no connection, or while another call was open. */
let owed: Receipt[] = [];
function payOwed() {
  const due = owed;
  owed = [];
  for (const r of due) ack(r);
}

const hub = new HubClient({
  role: "watch",
  version: VERSION,
  session: () => log.info(),
  onFrame: (frame) => {
    try {
      take(frame);
    } catch {
      // Without a receipt the hub keeps the words and sends them again.
    }
  },
  onReady: () => {
    if (toldDown)
      print([noteLine("The call's background process is back. Words you missed follow.")]);
    downSince = undefined;
    toldDown = false;
    payOwed();
  },
  onDown: () => {
    pieces = []; // They have no receipt, so the hub sends them again.
    downSince ??= Date.now();
  },
  onRefused: () => {
    print([
      noteLine(
        "agent-voice and agent-comms don't fit together. One of them needs an update; write that in the chat.",
      ),
    ]);
  },
});

const notice = new RestartNotice(print, (frame) => void hub.send(frame));

function take(f: Frame) {
  if (f.type === "restart.soon" || f.type === "restart.over") return notice.take(f);
  if (f.type === "words.missing") {
    const line = missingLine(f);
    return void (line && print([line]));
  }
  if (f.type === "user.quiet") return print([quietLine(Math.max(last, Number(f.read) || 0))]);
  if (f.type !== "words" && f.type !== "task.comment") return;
  if (!Number.isInteger(f.seq)) return;
  // A comment names no call; it comes in the one that is open.
  const before = call;
  call = String(f.call ?? call ?? "");
  if (call !== before) last = 0;
  const receipt = { call, seq: f.seq };
  const status = receipts.status(receipt);
  if (status === "done") ack(receipt);
  // "open": printed already; the receipt follows when it is read.
  if (f.type === "words") {
    if (status === "new") pieces.push(f);
    clearTimeout(rest);
    if (f.more !== true) printWords();
    else rest = setTimeout(printWords, restMissing);
    return;
  }
  printWords(); // what was said before the comment stays before it
  if (status !== "new") return;
  const task = foldTasks(readAll(sessionFile(log.id))).find((t) => t.id === String(f.task));
  last = Math.max(last, f.seq);
  receipts.printed(receipt, NOT_YET);
  const messages = inMessages(commentLines(f, task), tagOf(f));
  for (const lines of messages.slice(0, -1)) print(lines);
  print(messages.at(-1)!, () => receipts.printed(receipt));
}

/** All pieces in one message. Each keeps its own receipt. */
function printWords() {
  if (!pieces.length) return;
  const group = pieces;
  pieces = [];
  const doubt = doubtOf(group, toldDoubt);
  const { lines, rest } = turnMessage(group, doubt?.line);
  if (doubt && lines.includes(doubt.line)) toldDoubt = doubt.told;
  const toFetch = rest.length ? restLine(rest) : "";
  const given = group.map((f) => ({
    receipt: { call: String(f.call ?? call ?? ""), seq: f.seq },
    partly: rest.includes(f),
  }));
  last = Math.max(last, ...group.map((f) => f.seq));
  for (const { receipt, partly } of given) receipts.printed(receipt, NOT_YET, partly);
  print(lines, () => {
    for (const { receipt, partly } of given) {
      // An answer to a refusal, which shows them too, may have come first.
      if (receipts.status(receipt) !== "done") receipts.printed(receipt, Date.now(), partly);
      if (!partly) continue;
      unfetched.printed(receipt);
      reminders.set(keyOf(receipt), toFetch);
    }
  });
}

/** A short absence, such as a reload of the page, is not worth a message. */
function userHere(e: Ev) {
  const now = e.here === true;
  clearTimeout(leaving);
  leaving = undefined;
  if (now === here || (!now && here === undefined)) return;
  if (now) {
    // In a quiet call as well: the hub then only shows it.
    const hello = e.joined === true;
    print(
      hello ? [helloLine(e.name, Math.max(last, Number(e.read) || 0))] : hereLines(true, !everHere),
    );
    here = everHere = true;
  } else {
    leaving = setTimeout(() => {
      here = false;
      print(hereLines(false, false));
    }, 3000);
  }
}

function userMic(now: string) {
  const line = micLine(now);
  // "On" is the normal case, so the first report counts only when it is "muted".
  if (line && (now === "muted") !== (mic === "muted")) print([line]);
  mic = now;
}

function session(e: Ev) {
  // After /clear or compacting the session doesn't know it any more. What comes during compacting is read afterwards.
  if (e.ev === "start" || e.ev === "compact") toldDoubt = {};
  if (e.ev === "note" && e.text) print([noteLine(e.text)]);
  if (e.ev === "here") userHere(e);
  if (e.ev === "mic") userMic(String(e.mic));
  if (e.ev === "call") {
    if (e.open) {
      if (e.call && e.call !== call) last = 0;
      if (e.call) call = e.call;
      hub.start();
    } else {
      hub.stop();
      pieces = [];
      downSince = undefined;
      clearTimeout(leaving);
      here = mic = undefined;
      everHere = false;
    }
  }
  for (const receipt of receipts.event(e)) ack(receipt);
  remind(e);
  notice.event(e);
}

// `began` tells apart whether Claude Code started this late or it was slow itself.
log.write({ ev: "watch", pid: process.pid, began: Math.round(performance.timeOrigin) });
setInterval(() => {
  for (const e of log.update()) session(e);
  // Words printed a moment ago are about to begin a turn, and the line would end up in the middle of it.
  notice.tick(log.state === "idle" && printer.isFree());
  if (log.callOpen && !hub.ready) {
    downSince ??= Date.now();
    if (!toldDown && Date.now() - downSince > hubMissing) {
      toldDown = true;
      print([
        noteLine(
          "The call's background process can't be reached, so nothing the user says arrives now. It is tried again all the time.",
        ),
      ]);
    }
  }
}, 100);
/** How long the tools may be away, for example while plugins are loaded again. */
const toolsMissing = Number(process.env.AGENT_VOICE_TOOLS_MISSING_MS) || 5000;
let toolsGone: { pid?: number; since: number; told: boolean } | undefined;
setInterval(() => {
  if (!alive(claude)) process.exit(0);
  if (!log.callOpen || !log.tools || alive(log.tools)) return void (toolsGone = undefined);
  if (toolsGone?.pid !== log.tools) toolsGone = { pid: log.tools, since: Date.now(), told: false };
  if (toolsGone.told || Date.now() - toolsGone.since < toolsMissing) return;
  toolsGone.told = true;
  print([noToolsLine]);
}, 1000);
