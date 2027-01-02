// The Mac half of the link: waits at the meeting point for pages that have the code.
import ndc, { type DataChannel, type DescriptionType, type PeerConnection } from "node-datachannel";
import { Channel, type Frame, LOW, TIMING, type Timing } from "../common/channel";
import { cleanCode, type Keys, keysFromCode } from "../common/keys";
import { kinds } from "../common/kinds";
import {
  DEFAULT_BROKERS,
  DEFAULT_STUN,
  downTopic,
  type Meeting,
  openMeeting,
  upTopic,
} from "../common/meeting";
import { JOINING, WAITING } from "../common/mqtt";
import { OffersLog } from "./offers-log";

export interface MacLinkOptions {
  brokers?: string[];
  stun?: string[];
  /** In place of the keys for a call. */
  keys?: (code: string) => Promise<Keys>;
  timing?: Partial<Timing & { gatherMs: number; openMs: number; echoMs: number }>;
  events: {
    open: (page: string) => void;
    frame: (page: string, frame: Frame) => void;
    /** The page has no connection any more. Not for one that a newer one has replaced. */
    gone: (page: string) => void;
    log?: (what: string, detail?: Record<string, string | number>) => void;
    /** Every meeting point is lost, since when, or one is there again. Never if they weren't all there once. */
    meeting?: (lostAt: number | undefined) => void;
  };
}

// The library keeps up to 1 MiB of its own, which nothing can overtake. It never keeps less than the
// largest message, 256 KiB if that isn't set too. A piece of ours has at most 16 KiB.
const MAX_MESSAGE = 64 * 1024;
ndc.setSctpSettings({ sendBufferSize: 128 * 1024 });

interface Guest {
  page: string;
  /** For the log, instead of any id. */
  number: number;
  at: number;
  offer: string;
  peer: PeerConnection;
  /** The answer, once it is ready; the same offer gets the same one again. */
  answer?: Record<string, unknown>;
  channel?: Channel;
  timer?: ReturnType<typeof setTimeout>;
}

// Only somebody with the code can start these. The limit is for a program that has gone wild.
// A page has at most three open at a time, and each stays here for 20 seconds.
const MAX_CONNECTING = 16;
// The sealed messages can be recorded and sent again by anybody. So an offer counts once, and only
// while it is fresh. The time allows for clocks that differ.
const FRESH_MS = 5 * 60 * 1000;
/** So long after an offer somebody counts as joining. */
const JOINING_MS = 60_000;
const PAGE_ID = /^[\w-]{1,64}$/;

export class MacLink {
  private code: string | null = null;
  private keys: Keys | null = null;
  private meeting: Meeting | null = null;
  private allWereThere = false;
  /** Since when no meeting point is there any more. */
  lostAt?: number;
  private readonly timing;
  private readonly connecting = new Map<string, Guest>();
  private readonly pages = new Map<string, Guest>();
  /** Offers that were used, with the time until which they would count as fresh. */
  private readonly used = new Map<string, number>();
  private run = 0;
  private offers = 0;
  private offerAt = -Infinity;
  private readonly offersLog = new OffersLog((what, detail) => this.log(what, detail));

  constructor(private readonly options: MacLinkOptions) {
    this.timing = {
      ...TIMING,
      gatherMs: 3000,
      openMs: 20_000,
      echoMs: WAITING.echoMs,
      ...options.timing,
    };
  }

  /** The same code again, however it is written, changes nothing: a restart of the hub keeps the pages. */
  async listen(code: string): Promise<void> {
    if (this.code !== null && cleanCode(code) === cleanCode(this.code)) return;
    this.stop();
    this.code = code;
    const run = this.run;
    const keys = await (this.options.keys ?? keysFromCode)(code);
    if (run !== this.run) return;
    this.keys = keys;
    this.meeting = openMeeting({
      brokers: this.options.brokers ?? DEFAULT_BROKERS,
      keys,
      topic: upTopic(keys),
      message: (message) => void this.fromPage(message),
      pace: () =>
        Date.now() - this.offerAt < JOINING_MS
          ? JOINING
          : { ...WAITING, echoMs: this.timing.echoMs },
      change: (online, broker, why) => {
        this.log("meeting point", { online, broker, ...(why ? { why } : {}) });
        if (run === this.run) this.count(online);
      },
    });
  }

  private count(online: number): void {
    // If only one could ever be reached, its own outage would look like a lost internet.
    if (online === (this.options.brokers ?? DEFAULT_BROKERS).length) this.allWereThere = true;
    const isLost = online === 0 && this.allWereThere;
    if (isLost === (this.lostAt !== undefined)) return;
    this.lostAt = isLost ? Date.now() : undefined;
    this.options.events.meeting?.(this.lostAt);
  }

  stop(): void {
    this.run++;
    this.allWereThere = false;
    this.lostAt = undefined;
    this.code = null;
    this.meeting?.close();
    this.meeting = null;
    for (const guest of this.connecting.values()) this.end(guest);
    for (const guest of this.pages.values()) this.end(guest);
    this.offersLog.sum();
  }

  get connected(): string[] {
    return [...this.pages.keys()];
  }

  send(page: string, frame: Frame): boolean {
    const channel = this.pages.get(page)?.channel;
    channel?.send(frame);
    return channel !== undefined;
  }

  private log(what: string, detail?: Record<string, string | number>): void {
    this.options.events.log?.(what, detail);
  }

  private async fromPage(message: Record<string, unknown>): Promise<void> {
    const { page, offer, sdp } = message;
    if (message.type !== "offer" || typeof page !== "string" || !PAGE_ID.test(page)) return;
    if (typeof offer !== "string" || typeof sdp !== "string") return;
    const reply = (answer: Record<string, unknown>) =>
      this.meeting?.publish(downTopic(this.keys!, page), {
        v: 1,
        page,
        try: message.try,
        offer,
        ...answer,
      });
    if (message.v !== 1) {
      this.offersLog.refused("version", page);
      await reply({ type: "refuse", code: "version", text: "Update agent-comms on the Mac." });
      return;
    }
    const known = this.connecting.get(offer) ?? this.pages.get(page);
    if (known?.offer === offer) {
      if (known.answer) await reply(known.answer);
      return;
    }
    if (this.used.has(offer)) return;
    if (typeof message.at !== "number" || Math.abs(Date.now() - message.at) > FRESH_MS) {
      this.offersLog.refused("clock", page);
      const text = "The clocks of this device and of the Mac differ by more than five minutes.";
      await reply({ type: "refuse", code: "clock", text });
      return;
    }
    this.remember(offer, message.at);
    this.offerAt = Date.now();
    const number = ++this.offers;
    // The clocks of both sides can differ, so this is a hint only.
    const ageMs = Date.now() - message.at;
    this.offersLog.step("offer", page, { number, ageMs, kinds: kinds(sdp) });
    if (this.connecting.size >= MAX_CONNECTING) {
      this.log("too many connecting");
      this.end(this.connecting.values().next().value!, "too many");
    }
    const guest = this.accept(page, number, offer, sdp);
    if (!guest) return;
    await this.gathered(guest.peer);
    const local = guest.peer.localDescription();
    if (this.connecting.get(offer) !== guest) return;
    if (!local) return this.end(guest, "no answer");
    guest.answer = { type: "answer", sdp: local.sdp };
    const online = this.meeting?.online() ?? 0;
    const ms = Date.now() - guest.at;
    this.offersLog.step("answered", page, { number, ms, kinds: kinds(local.sdp), online });
    await reply(guest.answer);
  }

  private remember(offer: string, at: number): void {
    for (const [old, until] of this.used) if (until < Date.now()) this.used.delete(old);
    this.used.set(offer, at + FRESH_MS);
  }

  private accept(page: string, number: number, offer: string, sdp: string): Guest | null {
    const peer = new ndc.PeerConnection("link", {
      iceServers: this.options.stun ?? DEFAULT_STUN,
      maxMessageSize: MAX_MESSAGE,
    });
    const guest: Guest = { page, number, at: Date.now(), offer, peer };
    this.connecting.set(offer, guest);
    guest.timer = setTimeout(() => this.end(guest, "time"), this.timing.openMs);
    peer.onStateChange((state) => {
      if (state === "failed" || state === "closed") this.end(guest, state);
    });
    peer.onDataChannel((pipe) => this.opened(guest, pipe));
    try {
      peer.setRemoteDescription(sdp, "offer" as DescriptionType);
    } catch {
      this.end(guest, "not usable");
      return null;
    }
    return guest;
  }

  private async gathered(peer: PeerConnection): Promise<void> {
    const until = Date.now() + this.timing.gatherMs;
    while (Date.now() < until && peer.gatheringState() !== "complete") {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private opened(guest: Guest, pipe: DataChannel): void {
    if (this.connecting.get(guest.offer) !== guest || pipe.getLabel() !== "ac1") {
      pipe.close();
      return;
    }
    clearTimeout(guest.timer);
    this.connecting.delete(guest.offer);
    // Only now does the page's earlier connection end. A recorded offer that somebody
    // sends again never gets this far, so it can't throw the page out.
    const before = this.pages.get(guest.page);
    if (before) this.replace(before);
    const channel = new Channel(
      {
        send: (text) => {
          if (pipe.isOpen()) pipe.sendMessage(text);
        },
        buffered: () => (pipe.isOpen() ? pipe.bufferedAmount() : 0),
      },
      {
        lost: () => this.end(guest),
        // It may be this Mac's network, and then the page needs the brokers to come back.
        quiet: (quiet) => quiet && this.meeting?.check(),
        frame: (frame) => {
          if (this.pages.get(guest.page) !== guest) return;
          if (frame.type === "link.bye") {
            channel.send(frame);
            guest.timer = setTimeout(() => this.end(guest), 500);
            return;
          }
          this.options.events.frame(guest.page, frame);
        },
      },
      this.timing,
    );
    guest.channel = channel;
    this.pages.set(guest.page, guest);
    this.options.events.open(guest.page);
    pipe.setBufferedAmountLowThreshold(LOW);
    pipe.onBufferedAmountLow(() => channel.low());
    pipe.onClosed(() => this.end(guest));
    pipe.onMessage((data) => {
      if (typeof data === "string") channel.received(data);
    });
    const way = guest.peer.getSelectedCandidatePair();
    this.log("page connected", {
      ...{ number: guest.number, ms: Date.now() - guest.at },
      ...(way ? { local: way.local.type, remote: way.remote.type } : {}),
    });
  }

  /** If the older page is still alive, it is a copy with the same id. It has to stop, or the
   *  two would take the connection from each other without end. */
  private replace(guest: Guest): void {
    this.pages.delete(guest.page);
    guest.channel?.send({ v: 1, type: "link.replaced" });
    guest.timer = setTimeout(() => this.end(guest), 500);
    this.log("page replaced");
  }

  private end(guest: Guest, why = "ended"): void {
    clearTimeout(guest.timer);
    guest.channel?.end();
    if (this.connecting.get(guest.offer) === guest) {
      this.connecting.delete(guest.offer);
      const ms = Date.now() - guest.at;
      this.offersLog.step("not opened", guest.page, { number: guest.number, why, ms });
    }
    const wasOpen = this.pages.get(guest.page) === guest;
    if (wasOpen) this.pages.delete(guest.page);
    guest.peer.close();
    if (wasOpen) {
      this.log("page gone", { number: guest.number });
      this.options.events.gone(guest.page);
    }
  }
}
