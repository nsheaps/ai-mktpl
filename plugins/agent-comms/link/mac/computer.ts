// The connection to another computer of the user. The one that made the code waits, as for a page; the other one
// calls, as a page does. Only frames between two hubs go through, and nothing of a call or of a session.
import { createLink, type Link } from "../browser/index";
import type { Frame, Timing } from "../common/channel";
import { keysFromCode } from "../common/keys";
import { MacLink } from "./link";
import { fromPackages } from "./packages";

/** What may go to the other computer and come from there. The hub checks it too. */
export const FRAMES = new Set([
  "computer.hello",
  "computer.sessions",
  "computer.message",
  "computer.end",
  "computer.stored",
  "computer.bye",
]);
/** A code for a computer opens no call, and the other way around: the same code finds nobody there. */
const USE = "agent-comms-computers/1";
const keys = (code: string) => keysFromCode(code, USE);
/** Another computer has the place. It can be free later. */
const AGAIN_MS = 60_000;
/** The last frame, such as `computer.bye`, still has to get out. */
const LAST_MS = 500;

type How = "starting" | "no-meeting" | "waiting" | "no-way" | "clock" | "taken";
/** Until then a meeting point may still be on its way. */
const MEETING_MS = 5000;

export interface ComputerOptions {
  brokers?: string[] | undefined;
  stun?: string[] | undefined;
  timing?: Partial<Timing> | undefined;
  /** The other computer is there, or not any more. `who`: the id of the one that called. */
  here: (here: boolean, who?: string) => void;
  frame: (frame: Frame) => void;
  /** Why it isn't there yet, for the user. */
  how: (how: How) => void;
  log: (what: string, detail?: Record<string, string | number>) => void;
}

interface Way {
  send(frame: Frame): boolean;
  close(): void;
}

export class ComputerLink {
  private code?: string;
  private way?: Way;
  private isHere = false;
  private who?: string;
  /** The one that the code belongs to, as the hub has it on disk. */
  private only?: string;
  private how: How = "starting";
  private again?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ComputerOptions) {}

  /** The same code again changes nothing, but the hub is told anew. */
  open(code: string, made: boolean, id: string, only?: string): void {
    this.only = only;
    if (code === this.code) {
      if (this.isHere) this.options.here(true, this.who);
      else this.options.how(this.how);
      return;
    }
    this.close();
    this.code = code;
    this.how = "starting";
    setTimeout(() => {
      if (this.code === code && this.how === "starting") this.stands("no-meeting");
    }, MEETING_MS);
    const failed = (error: unknown) =>
      this.options.log("computer: could not start", { error: (error as Error).name });
    if (made) this.way = this.wait(code, failed);
    else this.call(code, id).catch(failed);
  }

  /** From now on only this one is let in. */
  belongsTo(only: string): void {
    this.only = only;
  }

  send(frame: Frame): void {
    if (FRAMES.has(String(frame.type))) this.way?.send(frame);
    else this.refused();
  }

  close(): void {
    clearTimeout(this.again);
    this.way?.close();
    this.way = this.code = undefined;
    this.isHere = false;
  }

  private stands(how: How): void {
    if (how === this.how) return;
    this.how = how;
    if (!this.isHere) this.options.how(how);
  }

  private refused(): void {
    this.options.log("computer: frame refused");
  }

  private here(isHere: boolean, who?: string): void {
    this.isHere = isHere;
    this.who = who;
    this.options.log(isHere ? "computer: connected" : "computer: gone");
    this.options.here(isHere, who);
    this.how = "waiting";
  }

  private received(frame: Frame): void {
    if (frame.v === 1 && FRAMES.has(String(frame.type))) this.options.frame(frame);
    else if (frame.type !== "ping") this.refused();
  }

  private wait(code: string, failed: (error: unknown) => void): Way {
    const { brokers, stun, timing, log } = this.options;
    // Whoever comes first, until the hub says whom the code belongs to. A third one with the same code
    // doesn't get the place then, also not while the second is away.
    let holder: string | undefined;
    let closed = false;
    const link = new MacLink({
      ...{ brokers, stun, timing, keys },
      events: {
        log: (what, detail) => {
          log(`computer: ${what}`, detail);
          if (closed || this.isHere) return;
          // After many offers the log only counts them.
          const steps = [what, ...Object.keys(detail ?? {})];
          if (steps.some((step) => step.startsWith("not opened"))) this.stands("no-way");
          else if (what === "meeting point" && !detail?.online) this.stands("no-meeting");
          else if (what === "meeting point" && this.how !== "no-way") this.stands("waiting");
          else if (what === "offer refused" && detail?.why === "clock") this.stands("clock");
        },
        open: (page) => {
          if (closed) return;
          if ((this.only ?? holder ?? page) !== page) {
            log("computer: a third one was refused");
            return void link.send(page, { v: 1, type: "computer.taken" });
          }
          holder = page;
          this.here(true, page);
        },
        gone: (page) => {
          if (closed || page !== holder) return;
          holder = undefined;
          this.here(false);
        },
        frame: (page, frame) => {
          if (!closed && page === holder) this.received(frame);
        },
      },
    });
    link.listen(code).catch(failed);
    return {
      send: (frame) => holder !== undefined && link.send(holder, frame),
      close: () => {
        closed = true;
        if (holder === undefined) return link.stop();
        setTimeout(() => link.stop(), LAST_MS);
      },
    };
  }

  private async call(code: string, id: string): Promise<void> {
    const { brokers, stun, timing, log } = this.options;
    if (globalThis.RTCPeerConnection === undefined)
      Object.assign(globalThis, {
        RTCPeerConnection: (await fromPackages("node-datachannel/polyfill")).RTCPeerConnection,
      });
    if (this.code !== code) return;
    const link: Link = createLink({
      page: id,
      keys,
      ...(brokers ? { brokers } : {}),
      ...(stun ? { stun } : {}),
      ...(timing ? { timing } : {}),
    });
    const isMine = () => this.way === way;
    const later = () => {
      this.way = undefined;
      void link.close();
      this.again = setTimeout(() => {
        this.call(code, id).catch(() => log("computer: could not start"));
      }, AGAIN_MS);
    };
    const way: Way = { send: (frame) => link.send(frame), close: () => void link.close() };
    this.way = way;
    link.on("state", (state, info) => {
      if (!isMine() || state === "quiet") return;
      const isHere = state === "connected";
      if (state === "refused" && info?.code === "clock") this.stands("clock");
      if (!isHere && !this.isHere) log(`computer: ${state}`, info?.code ? { code: info.code } : {});
      // After a silence it is `connected` again without having been lost.
      if (isHere !== this.isHere) this.here(isHere);
      // Then the link has ended for good.
      if (state === "refused" && info?.code === "replaced") later();
    });
    link.on("joining", ({ stage, reason, online }) => {
      if (!isMine() || stage === "open" || stage === "preparing" || reason === "refused") return;
      if (online === 0)
        return reason === "no-meeting-point" ? this.stands("no-meeting") : undefined;
      this.stands(reason === "no-direct-connection" ? "no-way" : "waiting");
    });
    link.on("frame", (frame) => {
      if (!isMine()) return;
      if (frame.type !== "computer.taken") return this.received(frame);
      log("computer: another one has the place");
      if (this.isHere) this.here(false);
      this.stands("taken");
      later();
    });
    await link.connect(code);
  }
}
