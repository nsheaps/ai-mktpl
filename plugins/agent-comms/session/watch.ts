/**
 * The watcher. Claude Code runs it as a plugin monitor: what it prints reaches the session by itself.
 *
 * Claude Code does not start a monitor again, so this one never ends while its session lives, also
 * when the session doesn't take part. It does end with the session, also when that was killed:
 * otherwise it would take messages nobody reads.
 */
import { claudePid } from "./claude-pid.ts";
import { reportFaults } from "./fault.ts";
import { expiredLine, refusedLine, messageLines, noteLine, PARTED } from "./format.ts";
import { HubClient, HubError, type Frame } from "./hub-client.ts";
import { Receipts } from "./receipts.ts";
import { SessionLog } from "./session-log.ts";
import { alive, type Ev } from "./store.ts";
import { VERSION } from "./version.ts";

reportFaults();

const claude = claudePid();
const log = new SessionLog(claude);
const hubMissing = Number(process.env.AGENT_COMMS_HUB_MISSING_MS) || 60_000;

/** Receipts count by numbers, messages have names. So each message gets a number here. */
const receipts = new Receipts();
const numbers = new Map<string, number>();
const names: string[] = [];
const receipt = (message: string) => {
  if (!numbers.has(message)) numbers.set(message, names.push(message) - 1);
  return { call: "messages", seq: numbers.get(message)! };
};

const began = Date.now();
let joined = false;
/** The hub is there, but too old. The tools say so when they are used; it is no reason for a line. */
let refused = false;
let downSince = 0;
let toldDown = false;
let toolsSince = Date.now();
let toldTools = false;
/** Receipts that fell due while there was no connection. */
let owed: string[] = [];

const print = (lines: string[]) => process.stdout.write(lines.join("\n") + "\n");

function ack(message: string) {
  if (!hub.send({ type: "ack", message })) owed.push(message);
}

/**
 * Takes messages only, never the words of a call. A hub that doesn't know this role refuses it before
 * it has changed anything, so agent-voice loses nothing. The role `watch` is never used instead.
 */
class MessageClient extends HubClient {
  override send(frame: Frame): boolean {
    if (frame.type !== "hello") return super.send(frame);
    if (refused) downSince = Date.now(); // the hub that refused is gone
    refused = false;
    return super.send({ ...frame, role: "watch.messages" });
  }

  override async request(frame: Frame, ms?: number): Promise<Frame> {
    try {
      return await super.request(frame, ms);
    } catch (e) {
      const old = frame.type === "hello" && e instanceof HubError && e.code === "bad-frame";
      if (!old) throw e;
      refused = true;
      log.write({ ev: "refused" });
      // Never answered, so the connection stays open. It closes when that hub ends, and only then is
      // there a new try. That works without the tools, too.
      return new Promise<Frame>(() => {});
    }
  }
}

const hub: HubClient = new MessageClient({
  role: "watch",
  version: VERSION,
  session: () => log.hello(),
  onFrame: (frame) => {
    try {
      take(frame);
    } catch {
      // Without a receipt the hub keeps the message and sends it again.
    }
  },
  onReady: () => {
    toldDown = false;
    log.write({ ev: "watching" });
    const due = owed;
    owed = [];
    for (const message of due) ack(message);
  },
  onDown: () => {
    downSince = Date.now();
  },
  onRefused: () => {
    toldDown = true;
    print([noteLine("Messages can't arrive: the parts of agent-comms have different versions.")]);
  },
});

function take(f: Frame) {
  const expired = f.type === "message.state" && f.state === "expired";
  const refused = f.type === "message.state" && f.state === "refused";
  if ((f.type !== "message" && !expired && !refused) || typeof f.message !== "string") return;
  const r = receipt(f.message);
  const status = receipts.status(r);
  if (status === "done") return ack(f.message);
  if (status === "open") return; // printed already; the receipt follows when it is read
  print(expired ? [expiredLine(f)] : refused ? [refusedLine(f)] : messageLines(f));
  receipts.printed(r);
}

function setJoined(now: boolean) {
  if (now === joined) return;
  joined = now;
  toldDown = false;
  downSince = Date.now();
  refused = false;
  if (now) hub.start();
  else hub.stop();
}

function session(e: Ev) {
  // An older one was printed by a watcher before this one.
  if (e.ev === "expired" && Number(e.at) >= began)
    take({ type: "message.state", state: "expired", ...e.frame });
  if (e.ev === "parted" && Number(e.at) >= began) print([noteLine(PARTED)]);
  if (e.ev === "undelivered" && Number(e.at) >= began)
    take({ type: "message.state", state: "refused", ...e.frame });
  const known = e.ev === "read" && numbers.has(e.message);
  const ev = known ? { ...e, ...receipt(e.message) } : e;
  for (const r of receipts.event(ev)) ack(names[r.seq]!);
}

function reportMissingHub() {
  if (!joined || hub.ready || toldDown || refused || Date.now() - downSince < hubMissing) return;
  toldDown = true;
  print([
    noteLine(
      "No messages from other sessions arrive now: the background process of agent-comms can't be reached. It is tried again all the time; nothing to do.",
    ),
  ]);
}

/** Messages still arrive then, but the session can't answer, and nobody starts the hub again. */
function reportMissingTools() {
  if (!joined || alive(log.tools)) {
    toolsSince = Date.now();
    toldTools = false;
  } else if (!toldTools && Date.now() - toolsSince > hubMissing) {
    toldTools = true;
    const receiving = hub.ready ? "Messages still arrive" : "Messages don't arrive either";
    print([
      noteLine(
        `The tools of agent-comms are not running, so this session can't send. ${receiving}. The user can start them again with /mcp.`,
      ),
    ]);
  }
}

log.write({ ev: "watch", pid: process.pid });
setInterval(() => {
  for (const e of log.update()) session(e);
  setJoined(log.in);
  if (alive(log.tools)) reportMissingHub();
  reportMissingTools();
}, 100);
setInterval(() => {
  if (!alive(claude)) process.exit(0);
}, 1000);
