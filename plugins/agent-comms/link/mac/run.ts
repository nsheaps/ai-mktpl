// The link process: pages on one side, the hub on the other. It passes frames on.
import { homedir } from "node:os";
import { join } from "node:path";
import { fits, type Frame, type Timing, tooLarge } from "../common/channel";
import { ComputerLink } from "./computer";
import { HubConnection } from "./hub";
import { MacLink } from "./link";
import { openLog } from "./log";

export const VERSION = "0.1.0";
const ALONE_MS = 10 * 60 * 1000;

const list = (name: string) => process.env[name]?.split(",").filter(Boolean);

/** What a page may send to the hub. The hub checks it too; other frames can start programs. */
const FROM_PAGE = new Set([
  "page.join",
  "page.leave",
  "history.get",
  "audio",
  "mic",
  "played",
  "page.note",
  "task.comment",
  "here",
  "typed",
  "ping",
]);

interface Call {
  link: MacLink;
  /** The hub connected again, and the pages have not been told yet. */
  tellNew: boolean;
}

export interface RunOptions {
  base?: string;
  brokers?: string[];
  stun?: string[];
  timing?: Partial<Timing>;
  exit?: (code: number) => void;
}

export function run(options: RunOptions = {}): { stop: () => void } {
  const base = options.base ?? process.env.AGENT_COMMS_DIR ?? join(homedir(), ".agent-comms");
  const brokers = options.brokers ?? list("AGENT_COMMS_BROKERS");
  const stun = options.stun ?? list("AGENT_COMMS_STUN");
  const log = openLog(base);
  const calls = new Map<string, Call>();
  const told = new Set<string>();

  const computer = new ComputerLink({
    ...{ brokers, stun, timing: options.timing, log },
    here: (here, who) => hub.send({ v: 1, type: "computer.here", here, ...(who ? { who } : {}) }),
    frame: (frame) => hub.send({ v: 1, type: "computer.got", frame }),
    how: (how) => hub.send({ v: 1, type: "computer.how", how }),
  });

  const hub = new HubConnection(join(base, "run", "hub.sock"), VERSION, {
    ready: () => {
      log("hub connected");
      for (const call of calls.values()) call.tellNew = true;
    },
    down: () => {
      log("hub lost");
      for (const { link } of calls.values()) toPages(link, { v: 1, type: "hub.gone" });
    },
    frame: fromHub,
  });

  function listen(call: string, code: string): void {
    const known = calls.get(call);
    const link: MacLink =
      known?.link ??
      new MacLink({
        brokers,
        stun,
        timing: options.timing,
        events: {
          log,
          open: (page) => {
            if (!hub.online) link.send(page, { v: 1, type: "hub.gone" });
          },
          gone: (page) => {
            for (const key of told) if (key.startsWith(`${page} `)) told.delete(key);
            hub.send({ v: 1, type: "page.gone", page, call });
          },
          frame: (page, frame) => {
            const answer = fromPage(frame, page, call);
            if (answer) link.send(page, answer);
          },
        },
      });
    calls.set(call, { link, tellNew: false });
    link.listen(code).catch(() => log("code not usable"));
    if (known?.tellNew) toPages(link, { v: 1, type: "hub.new" });
  }

  /** One line for each page and reason, so that nobody can fill the log. */
  function refused(page: string, why: string): void {
    const key = `${page} ${why}`;
    if (told.has(key)) return;
    told.add(key);
    log("frame refused", { why });
  }

  /** Passes a frame on to the hub. What it returns goes back to the page. */
  function fromPage(frame: Frame, page: string, call: string): Frame | undefined {
    if (frame.v !== 1) {
      refused(page, "version");
      // The hub would close the connection, and with it that of every other page.
      const text = "The page and agent-comms on the Mac don't fit together. Update both.";
      return { v: 1, type: "error", re: frame.id, code: "version", text };
    }
    if (!FROM_PAGE.has(String(frame.type))) {
      refused(page, "type");
      return undefined;
    }
    if (!fits(frame)) {
      refused(page, "too-large");
      return tooLarge(frame);
    }
    hub.send({ ...frame, page, call });
    return undefined;
  }

  function toPages(link: MacLink, frame: Frame): void {
    for (const page of link.connected) link.send(page, frame);
  }

  function fromHub(frame: Frame): void {
    const call = typeof frame.call === "string" ? frame.call : undefined;
    if (frame.type === "computer.open") {
      const only = typeof frame.only === "string" ? frame.only : undefined;
      computer.open(String(frame.code), frame.made === true, String(frame.id), only);
    } else if (frame.type === "computer.only") {
      computer.belongsTo(String(frame.only));
    } else if (frame.type === "computer.send") {
      computer.send(frame.frame as Frame);
    } else if (frame.type === "computer.close") {
      computer.close();
    } else if (frame.type === "link.listen") {
      if (call && typeof frame.code === "string") listen(call, frame.code);
    } else if (frame.type === "link.stop") {
      if (!call) return;
      calls.get(call)?.link.stop();
      calls.delete(call);
    } else if (frame.type === "replaced") {
      log("replaced");
      stop(0);
    } else if (typeof frame.page === "string") {
      // The same page can still be in the call it was in before, until that loss is noticed.
      if (call) calls.get(call)?.link.send(frame.page, frame);
      else for (const { link } of calls.values()) link.send(frame.page, frame);
    } else if (frame.type === "error") {
      log("error from hub", { code: String(frame.code) });
      // The versions don't fit: trying again would not help.
      if (frame.code === "version") stop(0);
    } else if (frame.type !== "ok" && call && calls.has(call)) {
      toPages(calls.get(call)!.link, frame);
    }
  }

  const alone = setInterval(() => {
    if (!hub.online && Date.now() - hub.downSince > ALONE_MS) stop(0);
  }, 10_000);

  function stop(code?: number): void {
    clearInterval(alone);
    for (const { link } of calls.values()) link.stop();
    calls.clear();
    computer.close();
    hub.close();
    log("ended");
    if (code !== undefined) (options.exit ?? process.exit)(code);
  }

  process.once("SIGTERM", () => stop(0));
  process.once("SIGINT", () => stop(0));
  log("started", { pid: process.pid });
  return { stop: () => stop() };
}
