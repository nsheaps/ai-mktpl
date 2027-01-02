// The browser half of the link. The page uses only `createLink`.
import { Channel, type Frame, LOW, TIMING, type Timing, fits, tooLarge } from "../common/channel";
import { type Keys, keysFromCode } from "../common/keys";
import { kinds } from "../common/kinds";
import {
  DEFAULT_BROKERS,
  DEFAULT_STUN,
  downTopic,
  type Meeting,
  openMeeting,
  upTopic,
} from "../common/meeting";
import { IN_CALL, JOINING } from "../common/mqtt";
import { type LinkNumbers, readNumbers } from "./numbers";

/** `quiet`: nothing has arrived for 3 seconds. It is `connected` again with the next frame, over
 *  the same connection, or `lost`: after 15 seconds, or when a second connection beside it is open.
 *  `connected` follows at once then. */
export type LinkState =
  "searching" | "connecting" | "connected" | "quiet" | "lost" | "failed" | "refused";

/** Why, for `refused` and `failed`. */
export interface LinkInfo {
  code?: string;
  text?: string;
}

/** One try for a connection, for the debug window: kinds of addresses, never an address. */
export interface Try {
  at: number;
  result: "waiting" | "answered" | "open" | "not opened" | "given up" | "refused";
  /** From the offer to the result. */
  ms: number;
  /** Beside an older connection that had gone quiet, or beside an earlier try. */
  beside: boolean;
  here: string;
  there: string;
}

/** How far joining has come, and why the last try ended. No code, name, address or description. */
export interface Joining {
  /** `preparing`: the key is made. `meeting`: no broker is reached yet. `waiting`: the offer is out,
   *  and nobody has answered. `opening`: the Mac has answered, the direct connection isn't open. */
  stage: "preparing" | "meeting" | "waiting" | "opening" | "open";
  since: number;
  /** Stays until a connection is open. */
  reason?: "no-meeting-point" | "no-answer" | "no-direct-connection" | "refused" | "lost";
  /** Brokers reached now, and how many there are. */
  online: number;
  brokers: number;
  /** Tries since `connect` or since the last open connection. */
  tries: number;
  /** Whether the browser lets the page reach the local network. Missing if it doesn't say. */
  localNetwork?: PermissionState;
}

/** What the browser did with the page, or a pause of its clock. */
export interface Happening {
  at: number;
  what: "frozen" | "resumed" | "hidden" | "visible" | "network changed" | "clock stood still";
  ms?: number;
}

export interface Link {
  /** Begins, and connects again by itself until `close`. Fails only for a code that is too short. */
  connect(code: string): Promise<void>;
  /** Frame to the hub; the answer says whether it was sent. It is dropped while not connected and
   *  when it is too large. A request that is too large gets the usual error as its answer. */
  send(frame: Frame): boolean;
  /** How the connection is, for the debug window. Nothing while there is none. */
  numbers(): Promise<LinkNumbers | undefined>;
  /** The last ones, the oldest first. */
  lastTries(): Try[];
  happened(): Happening[];
  joining(): Joining;
  /** On each change of the stage, the reason, the brokers or the permission. */
  on(event: "joining", handler: (joining: Joining) => void): void;
  on(event: "state", handler: (state: LinkState, info?: LinkInfo) => void): void;
  on(event: "frame", handler: (frame: Frame) => void): void;
  /** Sends what is queued, for 300 ms at most, and ends for good. */
  close(): Promise<void>;
}

export interface LinkOptions {
  brokers?: string[];
  stun?: string[];
  /** In place of the keys for a call. */
  keys?: (code: string) => Promise<Keys>;
  /** Stays the same through a reload; `tabPageId` gives one. */
  page: string;
  timing?: Partial<Timing & Steps>;
}

interface Steps {
  /** So long without an answer to a further try before nobody counts as there any more. */
  goneMs: number;
  /** So long without any broker before the user is told. */
  meetingMs: number;
  /** Silence before a second connection begins beside the present one. Not sooner: many a break ends
   *  by itself, and once the Mac has answered there is no way back, which cuts a reply. */
  secondMs: number;
  /** After a change of the network, or when the page is in front again. */
  signMs: number;
  /** So long for the browser to begin a connection; it normally takes milliseconds. Twice as long
   *  after each time in vain, for a device that is only slow. */
  startMs: number;
  /** After the browser has refused to begin one: now and then Chrome does ("Fingerprint provided
   *  but no identity available"), and the next one works. Also twice as long each time. */
  againMs: number;
  /** So long at most for the browser to collect its addresses. On a phone it often doesn't finish. */
  gatherMs: number;
  /** With a public address, and no further one for so long, the first offer goes out. */
  enoughMs: number;
  repeatMs: number;
  /** An offer without an answer is made anew, because a router forgets the addresses in it. Sooner
   *  than the Mac's 20 seconds: after those it doesn't answer the same offer again. */
  renewMs: number;
  openMs: number;
  /** An answered try that isn't open yet goes on, but the next one begins beside it. */
  besideMs: number;
  /** The pause after TRIES in vain while nobody looks at the page. */
  retryMs: number;
  /** The same while somebody does. */
  seenRetryMs: number;
}
const STEPS: Steps = {
  meetingMs: 5000,
  goneMs: 8000,
  signMs: 2500,
  secondMs: 8000,
  startMs: 3000,
  againMs: 100,
  gatherMs: 3000,
  enoughMs: 500,
  repeatMs: 3000,
  renewMs: 15_000,
  openMs: 15_000,
  besideMs: 4000,
  retryMs: 15_000,
  seenRetryMs: 3000,
};
const TRIES = 3;
const SHOWN = 12;
/** So long after a working connection it goes on without a pause: the way was there just now. */
const NO_PAUSE_MS = 120_000;
/** So long the Mac may still say that a try of this page has taken the place. */
const OWN_MS = 15_000;
const CLOSE_MS = 300;
/** A try that is so new has the addresses of the present network. */
const SIGN_AGAIN_MS = 1000;
/** Chrome on Android freezes a hidden page after a few minutes. */
const PAGE_EVENTS = ["visibilitychange", "freeze", "resume"];
const PAGE_KEY = "agent-comms/1/page";

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().replaceAll("-", "")}`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The tab's page id. A copied tab brings the same id along, so it gets a new one. Another page at
 *  the same origin takes a key of its own. */
export async function tabPageId(key = PAGE_KEY): Promise<string> {
  const stored = sessionStorage.getItem(key);
  if (stored && (await claim(`${key}/${stored}`))) return stored;
  const fresh = newId("pg");
  sessionStorage.setItem(key, fresh);
  await claim(`${key}/${fresh}`);
  return fresh;
}

const claimed = new Set<string>();

async function claim(name: string): Promise<boolean> {
  if (claimed.has(name) || !navigator.locks) return true;
  // After a reload the old document may still hold the lock for a moment.
  for (let attempt = 0; attempt < 5; attempt++) {
    const free = await new Promise<boolean>((resolve) => {
      void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        return lock ? new Promise(() => {}) : undefined;
      });
    });
    if (free) {
      claimed.add(name);
      return true;
    }
    await sleep(100);
  }
  return false;
}

export function createLink(options: LinkOptions): Link {
  return new BrowserLink(options);
}

interface Attempt {
  offer: string;
  at: number;
  number: number;
  peer: RTCPeerConnection;
  /** Its addresses are collected, or the time for that is over. */
  ready: boolean;
  answered: boolean;
  timers: ReturnType<typeof setTimeout>[];
  shown: Try;
}

/** Only phones and ChromeOS say it. The other fields change all the time without a new network. */
const network = () =>
  (globalThis.navigator as { connection?: NetworkKind } | undefined)?.connection;
/** Somebody may be looking at the page and wait to get in. */
const isSeen = () => globalThis.document?.visibilityState === "visible";
/** The newer name first. A browser that doesn't know one throws. */
const LOCAL_NETWORK = ["local-network", "local-network-access"];
type NetworkKind = EventTarget & { type?: string };

class BrowserLink implements Link {
  private readonly steps: Timing & Steps;
  private stateHandlers: ((state: LinkState, info?: LinkInfo) => void)[] = [];
  private frameHandlers: ((frame: Frame) => void)[] = [];
  private joiningHandlers: ((joining: Joining) => void)[] = [];
  private joined: Pick<Joining, "stage" | "since" | "reason"> = { stage: "preparing", since: 0 };
  private begun = 0;
  private localNetwork?: PermissionStatus;
  private saidJoining = "";
  private state: LinkState | null = null;
  private keys: Keys | null = null;
  private meeting: Meeting | null = null;
  private tries = 0;
  /** An offer has gone out before all addresses were there. Until one opens, the others wait for all. */
  private hasHurried = false;
  /** How often in a row the browser has not begun a connection. */
  private stuck = 0;
  /** The newest is the last. Earlier ones were answered and may still open. */
  private attempts: Attempt[] = [];
  private shown: Try[] = [];
  private happenings: Happening[] = [];
  /** When a try ended that the Mac may have taken for open. */
  private ownAt = -Infinity;
  private lostAt = -Infinity;
  private wasOnline = false;
  private networkWas?: string;
  private channel: Channel | null = null;
  private peer: RTCPeerConnection | null = null;
  private onBye: () => void = () => {};
  private wait: ReturnType<typeof setTimeout> | undefined;
  private later: ReturnType<typeof setTimeout> | undefined;
  private alone: ReturnType<typeof setTimeout> | undefined;
  private told = false;
  /** Rises with each connect and close, so that late work of an earlier one ends. */
  private run = 0;

  constructor(private readonly options: LinkOptions) {
    this.steps = { ...TIMING, ...STEPS, ...options.timing };
  }

  on(event: "state" | "frame" | "joining", handler: never): void {
    if (event === "state") this.stateHandlers.push(handler);
    else if (event === "joining") this.joiningHandlers.push(handler);
    else this.frameHandlers.push(handler);
  }

  async connect(code: string): Promise<void> {
    this.stop();
    const run = this.run;
    this.tries = 0;
    this.hasHurried = false;
    this.lostAt = -Infinity;
    this.begun = 0;
    this.setState("searching");
    this.tellJoining();
    void this.askPermission();
    const keys = await (this.options.keys ?? keysFromCode)(code);
    if (run !== this.run) return;
    this.keys = keys;
    this.meeting = openMeeting({
      brokers: this.options.brokers ?? DEFAULT_BROKERS,
      keys,
      topic: downTopic(keys, this.options.page),
      message: (message) => void this.fromMac(message),
      change: () => this.meetingChanged(),
      pace: () => (this.channel ? IN_CALL : JOINING),
    });
    this.meetingChanged();
    this.wasOnline = false;
    this.networkWas = network()?.type;
    globalThis.addEventListener?.("online", this.networkIsBack);
    for (const type of PAGE_EVENTS) globalThis.document?.addEventListener(type, this.pageChanged);
    network()?.addEventListener?.("change", this.networkChanged);
    void this.begin();
  }

  /** Tells the user when no broker can be reached, and when one can again. */
  private meetingChanged(): void {
    const online = Boolean(this.meeting?.online());
    const back = online && !this.wasOnline;
    this.wasOnline = online;
    this.stage();
    if (online) {
      clearTimeout(this.alone);
      this.alone = undefined;
      if (this.told && !this.channel) this.setState("searching");
      const newest = this.attempts.at(-1);
      if (back && newest?.ready && !newest.answered && this.isStale(newest)) this.renew(newest);
      else this.sendOffer();
      return;
    }
    this.alone ??= setTimeout(() => {
      this.alone = undefined;
      if (this.channel || !this.meeting || this.meeting.online()) return;
      this.stage("no-meeting-point");
      this.setState("searching", {
        code: "no-meeting-point",
        text: "The servers that bring both sides together can't be reached.",
      });
    }, this.steps.meetingMs);
  }

  private readonly networkIsBack = (): void => {
    this.meeting?.check();
    const newest = this.attempts.at(-1);
    if (!this.channel) {
      this.tries = 0;
      return this.tryNow(newest);
    }
    // One that has begun beside it has the addresses of the network before.
    if (!newest) this.askForSign(this.channel);
    else if (!newest.answered) this.renew(newest);
    else if (this.mayTryMore()) void this.add();
  };

  /** Without a connection, now that the way may be free: a try that has been answered may be about to
   *  open, so it goes on, and one with today's addresses begins beside it. */
  private tryNow(newest?: Attempt): void {
    if (!newest) return void this.begin();
    if (!newest.answered) {
      // One that still collects its addresses may have begun without a network.
      const old = Date.now() - newest.at >= SIGN_AGAIN_MS;
      if (newest.ready ? this.isStale(newest) : old) this.renew(newest);
      else this.sendOffer();
      return;
    }
    if (Date.now() - newest.at < SIGN_AGAIN_MS) return; // Two events for the same moment.
    if (this.attempts.length >= TRIES) this.drop(this.attempts[0]!, "given up");
    void this.add();
  }

  private readonly networkChanged = (): void => {
    const type = network()?.type;
    if (type === this.networkWas) return;
    this.networkWas = type;
    this.note("network changed");
    if (type !== "none") this.networkIsBack();
  };

  /** Its timers may have been slow or stopped while nobody saw the page. */
  private readonly pageChanged = ({ type }: Event): void => {
    if (type === "freeze") return this.note("frozen");
    this.note(type === "resume" ? "resumed" : document.hidden ? "hidden" : "visible");
    if (type !== "resume" && document.hidden) return;
    this.meeting?.check();
    if (!this.channel) return;
    // The Mac has given it up by now.
    if (this.channel.silentMs >= this.steps.lostMs) this.beside();
    else this.askForSign(this.channel);
  };

  private note(what: Happening["what"], ms?: number): void {
    const one = { at: Date.now(), what, ...(ms === undefined ? {} : { ms }) };
    this.happenings = [...this.happenings, one].slice(-SHOWN);
  }

  /** Without one, a second connection begins beside the present one. */
  private askForSign(channel: Channel): void {
    const asked = Date.now();
    setTimeout(() => {
      if (this.channel === channel && channel.silentMs >= Date.now() - asked) this.beside();
    }, this.steps.signMs);
  }

  /** The present connection goes on: if it gives a sign before the Mac has answered, it stays. */
  private beside(): void {
    if (!this.channel || this.attempts.length > 0) return;
    clearTimeout(this.wait);
    this.tries = 0;
    void this.add();
  }

  private besideLater(channel: Channel): void {
    clearTimeout(this.later);
    this.later = setTimeout(
      () => {
        if (this.channel !== channel || channel.silentMs < this.steps.quietMs) return;
        if (channel.silentMs >= this.steps.secondMs) this.beside();
        // The clock stood still, and that time was taken off the silence.
        else this.besideLater(channel);
      },
      this.steps.secondMs - channel.silentMs + 20,
    );
  }

  /** The old connection lives. Once the Mac has answered there is no way back: it may have taken
   *  the new one already, and then hears nothing from the old one any more. */
  private oldLives(): void {
    if (this.attempts.some((attempt) => attempt.answered)) return;
    clearTimeout(this.wait);
    this.dropAttempts();
  }

  /** Made while there was no network, an offer has no address that the Mac could reach. An older
   *  one may have the addresses of another network. */
  private isStale({ at, peer }: Attempt): boolean {
    if (Date.now() - at > this.steps.repeatMs) return true;
    const asked = (this.options.stun ?? DEFAULT_STUN).length > 0;
    return asked && !/srflx|relay/.test(kinds(peer.localDescription?.sdp));
  }

  joining(): Joining {
    const state = this.localNetwork?.state;
    return {
      ...this.joined,
      online: this.meeting?.online() ?? 0,
      brokers: (this.options.brokers ?? DEFAULT_BROKERS).length,
      tries: this.begun,
      ...(state ? { localNetwork: state } : {}),
    };
  }

  /** Works out the stage anew; `reason` is why the last try ended. */
  private stage(reason = this.joined.reason): void {
    if (!this.meeting) return;
    const stage = this.channel
      ? "open"
      : this.attempts.some(({ answered }) => answered)
        ? "opening"
        : this.meeting.online() > 0
          ? "waiting"
          : "meeting";
    const since = stage === this.joined.stage ? this.joined.since : Date.now();
    this.joined = { stage, since, ...(reason && stage !== "open" ? { reason } : {}) };
    this.tellJoining();
  }

  private tellJoining(): void {
    const joining = this.joining();
    const { stage, reason, online, localNetwork } = joining;
    const said = [stage, reason, online, localNetwork].join();
    if (said === this.saidJoining) return;
    this.saidJoining = said;
    for (const handler of this.joiningHandlers) handler(joining);
  }

  private async askPermission(): Promise<void> {
    if (this.localNetwork) return;
    for (const name of LOCAL_NETWORK) {
      try {
        const status = await navigator.permissions.query({ name: name as PermissionName });
        this.localNetwork = status;
        status.onchange = () => {
          this.tellJoining();
          // Just allowed: what was tried before had no way.
          if (status.state === "granted" && this.meeting) this.networkIsBack();
        };
        return this.tellJoining();
      } catch {
        // Not known to this browser.
      }
    }
  }

  happened(): Happening[] {
    return this.happenings.map((one) => ({ ...one }));
  }

  lastTries(): Try[] {
    return this.shown.map((one) => ({ ...one }));
  }

  async numbers(): Promise<LinkNumbers | undefined> {
    return this.peer ? readNumbers(await this.peer.getStats()) : undefined;
  }

  send(frame: Frame): boolean {
    if (!this.channel) return false;
    if (!fits(frame)) {
      const answer = tooLarge(frame);
      if (answer) queueMicrotask(() => this.frameHandlers.forEach((handler) => handler(answer)));
      return false;
    }
    this.channel.send(frame);
    return true;
  }

  async close(): Promise<void> {
    const run = this.run;
    const until = Date.now() + CLOSE_MS;
    await this.channel?.drain(CLOSE_MS);
    if (run === this.run && this.channel) await this.finish(this.channel, until - Date.now());
    if (run === this.run) this.stop();
  }

  /** An empty queue only means that the data is on its way. The Mac answers `link.bye` once
   *  it has everything that was sent before. */
  private async finish(channel: Channel, ms: number): Promise<void> {
    const answered = new Promise<void>((resolve) => {
      this.onBye = resolve;
    });
    channel.send({ v: 1, type: "link.bye" });
    await Promise.race([answered, sleep(ms)]);
  }

  private stop(): void {
    this.run++;
    clearTimeout(this.wait);
    clearTimeout(this.later);
    clearTimeout(this.alone);
    this.alone = undefined;
    globalThis.removeEventListener?.("online", this.networkIsBack);
    for (const type of PAGE_EVENTS)
      globalThis.document?.removeEventListener(type, this.pageChanged);
    network()?.removeEventListener?.("change", this.networkChanged);
    this.dropAttempts();
    this.channel?.end();
    this.channel = null;
    this.peer?.close();
    this.peer = null;
    this.meeting?.close();
    this.meeting = null;
    this.joined = { stage: "preparing", since: Date.now() };
    this.saidJoining = "";
    this.state = null;
  }

  private setState(state: LinkState, info?: LinkInfo): void {
    if (state === this.state && !info && !this.told) return;
    this.state = state;
    this.told = info?.code === "no-meeting-point";
    for (const handler of this.stateHandlers) handler(state, info);
  }

  private dropAttempts(): void {
    for (const attempt of [...this.attempts]) this.drop(attempt, "given up");
  }

  private drop(attempt: Attempt, result: Try["result"]): void {
    this.attempts = this.attempts.filter((one) => one !== attempt);
    for (const timer of attempt.timers) clearTimeout(timer);
    this.show(attempt, result);
    if (attempt.peer === this.peer) return;
    if (attempt.answered) this.ownAt = Date.now();
    attempt.peer.close();
  }

  private show({ at, shown }: Attempt, result: Try["result"]): void {
    shown.result = result;
    shown.ms = Date.now() - at;
  }

  private has(attempt: Attempt): boolean {
    return this.attempts.includes(attempt);
  }

  /** One try, and none beside it. */
  private begin(): Promise<void> {
    this.dropAttempts();
    clearTimeout(this.wait);
    return this.add();
  }

  /** The same try with a new offer. */
  private renew(attempt: Attempt): void {
    this.drop(attempt, "given up");
    void this.add();
  }

  private async add(): Promise<void> {
    const peer = new RTCPeerConnection({
      iceServers: (this.options.stun ?? DEFAULT_STUN).map((urls) => ({ urls })),
    });
    const beside = this.channel !== null || this.attempts.length > 0;
    const at = Date.now();
    const attempt: Attempt = {
      offer: newId("o"),
      at,
      number: this.tries + this.attempts.length + 1,
      peer,
      ready: false,
      answered: false,
      timers: [],
      shown: { at, result: "waiting", ms: 0, beside, here: "", there: "" },
    };
    this.attempts.push(attempt);
    this.begun++;
    this.shown = [...this.shown, attempt.shown].slice(-SHOWN);
    const pipe = peer.createDataChannel("ac1");
    pipe.onopen = () => this.opened(attempt, pipe);
    // Failed, or closed before it was open: nothing more will come, so it doesn't wait for `openMs`.
    // After TRIES in a row it pauses for `retryMs` each time.
    const over = () => this.notOpened(attempt);
    pipe.onclose = over;
    peer.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(peer.connectionState)) over();
    };
    const { startMs, againMs } = this.steps;
    const limit = this.beginAgain(attempt, startMs);
    try {
      await peer.setLocalDescription();
    } catch {
      if (this.has(attempt)) this.beginAgain(attempt, againMs);
      return;
    }
    if (!this.has(attempt)) return;
    clearTimeout(limit);
    this.stuck = 0;
    await this.gathered(attempt);
    if (!this.has(attempt)) return;
    attempt.ready = true;
    attempt.shown.here = kinds(peer.localDescription?.sdp);
    this.sendOffer();
    attempt.timers.push(
      setInterval(() => this.sendOffer(), this.steps.repeatMs),
      setTimeout(() => {
        if (this.has(attempt) && !attempt.answered) this.renew(attempt);
      }, this.steps.renewMs),
      setTimeout(() => this.nobodyAnswers(attempt), this.steps.goneMs),
    );
  }

  private beginAgain(attempt: Attempt, ms: number): ReturnType<typeof setTimeout> {
    const again = () => {
      if (!this.has(attempt)) return;
      this.stuck++;
      this.renew(attempt);
    };
    const timer = setTimeout(again, Math.min(ms * 2 ** this.stuck, this.steps.renewMs));
    attempt.timers.push(timer);
    return timer;
  }

  private async gathered(attempt: Attempt): Promise<void> {
    const { peer } = attempt;
    if (peer.iceGatheringState === "complete") return;
    await Promise.race([
      sleep(this.steps.gatherMs),
      ...(this.hasHurried ? [] : [this.hasEnough(attempt)]),
      new Promise<void>((resolve) => {
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === "complete") resolve();
        };
      }),
    ]);
  }

  /** An offer is sent only once, so an address that comes later is lost to it. That is why only the
   *  first try leaves so early, and never without an address that can be reached from elsewhere. */
  private async hasEnough(attempt: Attempt): Promise<void> {
    const { gatherMs, enoughMs } = this.steps;
    const begun = Date.now();
    let since = begun;
    let known = "";
    while (this.has(attempt) && Date.now() - begun < gatherMs) {
      const { sdp = "" } = attempt.peer.localDescription ?? {};
      if (sdp !== known) [known, since] = [sdp, Date.now()];
      else if (kinds(sdp).includes("srflx") && Date.now() - since >= enoughMs) {
        this.hasHurried = attempt.peer.iceGatheringState !== "complete";
        return;
      }
      await sleep(50);
    }
  }

  private sendOffer(): void {
    const attempt = this.attempts.at(-1);
    if (!attempt?.ready || attempt.answered) return;
    void this.meeting?.publish(upTopic(this.keys!), {
      v: 1,
      type: "offer",
      page: this.options.page,
      try: attempt.number,
      offer: attempt.offer,
      at: attempt.at,
      sdp: attempt.peer.localDescription!.sdp,
    });
  }

  private async fromMac(message: Record<string, unknown>): Promise<void> {
    const attempt = this.attempts.find(({ offer }) => offer === message.offer);
    if (!attempt || attempt.answered) return;
    if (message.type === "refuse") {
      this.drop(attempt, "refused");
      this.stage("refused");
      // Beside a connection it says nothing about that one.
      if (this.channel) return;
      this.dropAttempts();
      this.setState("refused", {
        code: String(message.code ?? ""),
        text: String(message.text ?? ""),
      });
      this.wait = setTimeout(() => void this.begin(), this.steps.retryMs);
      return;
    }
    if (message.type !== "answer" || typeof message.sdp !== "string") return;
    attempt.answered = true;
    attempt.shown.there = kinds(message.sdp);
    this.show(attempt, "answered");
    this.stage();
    if (!this.channel) this.setState("connecting");
    attempt.timers.push(
      setTimeout(() => this.notOpened(attempt), this.steps.openMs),
      setTimeout(() => {
        if (this.has(attempt) && !this.waitsForAnswer() && this.mayTryMore()) void this.add();
      }, this.steps.besideMs),
    );
    try {
      await attempt.peer.setRemoteDescription({ type: "answer", sdp: message.sdp });
    } catch {
      this.notOpened(attempt);
    }
  }

  /** At most TRIES side by side, and after TRIES in vain it pauses, but not right after a working
   *  connection, nor while somebody looks at the page. None while the old connection gives signs of
   *  life. */
  private mayTryMore(): boolean {
    if (this.channel && this.channel.silentMs < this.steps.quietMs) return false;
    if (this.attempts.length >= TRIES) return false;
    return this.tries < TRIES || this.wasOpenJustNow() || isSeen();
  }

  /** One is under way already. */
  private waitsForAnswer(): boolean {
    return this.attempts.some(({ answered }) => !answered);
  }

  private noWay(): void {
    this.setState("failed", { code: "no-direct-connection" });
  }

  private wasOpenJustNow(): boolean {
    return this.channel !== null || Date.now() - this.lostAt < NO_PAUSE_MS;
  }

  /** The session answered an earlier try, but may have ended since. */
  private nobodyAnswers(attempt: Attempt): void {
    if (!this.has(attempt) || attempt.answered) return;
    if (this.meeting?.online()) this.stage("no-answer");
    if (this.state !== "connecting") return;
    this.tries = 0;
    this.setState("searching");
  }

  private notOpened(attempt: Attempt): void {
    if (!this.has(attempt)) return;
    this.drop(attempt, "not opened");
    this.stage("no-direct-connection");
    this.tries++;
    // The page says so while it goes on trying.
    if (this.tries === TRIES && !this.channel) this.noWay();
    if (this.waitsForAnswer()) return;
    // One that failed at once would else be followed by the next without end.
    const atOnce = this.tries >= TRIES && Date.now() - attempt.at < this.steps.besideMs;
    if (!atOnce && this.mayTryMore()) return void this.add();
    if (this.attempts.length > 0) return;
    if (!this.channel && this.state !== "failed") this.noWay();
    this.wait = setTimeout(
      () => {
        if (!this.channel) void this.begin();
        else if (this.channel.silentMs >= this.steps.secondMs) this.beside();
      },
      isSeen() ? Math.min(this.steps.seenRetryMs, this.steps.retryMs) : this.steps.retryMs,
    );
  }

  private opened(attempt: Attempt, pipe: RTCDataChannel): void {
    if (!this.has(attempt)) return;
    const [before, old] = [this.channel, this.peer];
    this.peer = attempt.peer;
    this.channel = null;
    this.drop(attempt, "open");
    this.dropAttempts();
    clearTimeout(this.wait);
    this.tries = 0;
    this.hasHurried = false;
    if (before) {
      before.end();
      old?.close();
      // What was under way there is gone, so the page has to join again.
      this.setState("lost");
    }
    const lost = () => {
      if (this.channel !== channel) return;
      channel.end();
      this.channel = null;
      this.lostAt = Date.now();
      this.peer?.close();
      this.peer = null;
      this.begun = this.attempts.length;
      this.stage("lost");
      this.setState("lost");
      this.meeting?.check();
      this.meetingChanged();
      // A try that has begun beside it goes on.
      const newest = this.attempts.at(-1);
      if (!newest) {
        this.tries = 0;
        void this.begin();
      } else if (newest.answered) this.setState("connecting");
    };
    let taken = false;
    const channel = new Channel(
      { send: (text) => pipe.send(text), buffered: () => pipe.bufferedAmount },
      {
        lost,
        slept: (ms) => this.note("clock stood still", ms),
        quiet: (quiet) => {
          this.setState(quiet ? "quiet" : "connected");
          if (!quiet) return;
          this.meeting?.check();
          this.besideLater(channel);
        },
        frame: (frame) => {
          if (frame.type === "ping") return;
          if (frame.type === "link.bye") return this.onBye();
          if (frame.type === "link.replaced") {
            // By this page's own try, which can be open on the Mac before it is here.
            taken = this.attempts.some(({ answered }) => answered);
            if (taken) return;
            if (Date.now() - this.ownAt < OWN_MS) return lost();
            this.stop();
            this.setState("refused", { code: "replaced", text: "Open in another tab." });
            return;
          }
          for (const handler of this.frameHandlers) handler(frame);
        },
      },
      this.steps,
    );
    this.channel = channel;
    this.stage();
    pipe.bufferedAmountLowThreshold = LOW;
    pipe.onbufferedamountlow = () => channel.low();
    pipe.onmessage = (event) => {
      if (typeof event.data === "string") channel.received(event.data);
      if (!taken && this.channel === channel && this.attempts.length > 0) this.oldLives();
    };
    pipe.onclose = lost;
    attempt.peer.onconnectionstatechange = () => {
      if (attempt.peer.connectionState === "failed") lost();
    };
    this.setState("connected");
  }
}
