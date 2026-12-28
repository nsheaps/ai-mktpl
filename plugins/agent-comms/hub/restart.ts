// A planned restart of the session: it is announced, waits until nobody is interrupted, and ends.
// All of the rule is here. The call says how things are and carries out what is decided.
// Whatever isn't surely known counts as no.
import { randomBytes } from "node:crypto";
import type { Frame } from "./frames";

/** Everything has to be fine for so long in a row. */
const QUIET_MS = 10_000;
/** And for so long before the announcement is said: a pause between two sentences isn't the end. */
const PAUSE_MS = 3_000;
/** After so long it gives up instead of restarting. */
const GIVE_UP_MS = 5 * 60_000;
/** But not later than this, however often a connection is lost and comes back. */
const LAST_MS = 20 * 60_000;
/** An announcement older than this is forgotten by whoever heard it. */
const FRESH_MS = 60_000;
/** The user has hung up or closed the page, and it was no reload. */
const LEFT_MS = 60_000;
/** The connection is lost. They may be talking on the move, and the page keeps that. */
const LOST_MS = 5 * 60_000;
/** A page that is alive says something every second. After so long without, nobody knows what the user does. */
const SILENT_MS = 3_000;
/** In silence, recognition is about a second behind. With more, somebody may be talking already. */
const BEHIND_MS = 3_000;
/** So long an announcement that couldn't be spoken stands on the page before it counts. */
const READ_MS = 30_000;
/** The session was to end at once. If it is still there, there was no restart. */
const STILL_HERE_MS = 45_000;
/** After so long without the session, the restart has failed. Whoever asks for it after that waits so long again. */
const FAILED_MS = 2 * 60_000;
/** Until the user has heard how long something is kept, some of that time is over: it may wait for a minute. */
const SAYING_MS = 60_000;
/** So often it is said aloud if it is taken back each time, as with a voice that hangs. Then it is only written. */
const MOST_TRIES = 3;
/** After so long without a sign the user may be asleep beside the open page. Then nobody speaks to them. */
const AWAKE_MS = 10 * 60_000;

export const FIRST =
  "I'm restarting. I'll be back in about half a minute; until then you can't reach me in the Claude app either.";
export const AGAIN = "I'm restarting now.";
export const AT_ONCE = "I'm restarting now without waiting, because you asked for it.";

export const IS_BACK = "The session is back.";
export const ANOTHER = "Another session is in the call now.";
/** `keptMs`: so long what the user says is still kept. Without the second sentence they might talk to nobody. */
export function notBackYet(keptMs: number): string {
  const minutes = Math.floor((keptMs - SAYING_MS) / 60_000);
  const kept =
    keptMs <= SAYING_MS
      ? "What you say now isn't kept."
      : minutes < 1
        ? "What you say is kept for less than another minute."
        : `What you say is still being kept, for at least ${minutes} more minute${minutes === 1 ? "" : "s"}.`;
  return `The session hasn't come back yet. ${kept}`;
}

/** The same to be read, perhaps much later: with the time, in whole minutes and never too late. */
export function notBackWritten(keptMs: number, now: number): string {
  const until = new Date(now + keptMs).toTimeString().slice(0, 5);
  const kept =
    keptMs < 60_000
      ? "What you say now isn't kept."
      : `What you say is still being kept until ${until}.`;
  return `The session hasn't come back yet. ${kept}`;
}

/** The user on the page: there, or since when not, and whether they left on purpose. */
export type Audience = "here" | "never" | { since: number; left: boolean };

/** What the rule sees of the call, and what it can do there. */
export interface Site {
  now(): number;
  audience(): Audience;
  quiet(): boolean;
  /** Somebody talks, or what was said isn't settled. */
  talking(): boolean;
  /** Surely idle. A helper's result or a task typed in the terminal starts a turn that the call knows nothing of. */
  idle(): boolean;
  /** Words and comments that the session hasn't dealt with. */
  unread(): number;
  /** Replies that wait or play. */
  replies(): number;
  /** When the user last spoke, typed or answered a task. The page reports a touch only in a quiet call. */
  signAt(): number | undefined;
  /** So long what the user says is still kept without the session. */
  keptMs(): number;
  /** The page in the call: when anything last came from it, and sound if its microphone works and is on. */
  page(): { seenAt: number; soundAt?: number | undefined; behindMs: number } | undefined;
  /**
   * Says something as the session. How it ends comes to `replyEnded`, perhaps before this returns, so the
   * entry is handed over first.
   */
  say(text: string, taken: (entry: string) => void): void;
  /** Puts it on the page without a sound. */
  write(text: string): void;
  tellSession(frame: Frame): void;
  store(mark: Mark | undefined): void;
  log(event: string, fields: Frame): void;
}

/** One running Claude Code: the name of its session, which outlives a restart, and its process. */
export interface Who {
  address: string;
  pid: number;
}

/** From `go` on, on disk. It has four ends: back, taken away, over, failed. */
export interface Mark extends Who {
  id: string;
  at: number;
  left?: number | undefined;
  failed?: true;
  /** The user knows that it has failed. */
  told?: true;
  /** It was only written, since they may have been asleep: it is said once they give a sign. */
  asleep?: true | undefined;
}

export type Answer =
  | { state: "go"; restart: string }
  | { state: "back" | "cancelled" }
  | { state: "not-now" | "over" | "too-late"; why: string };
type Reply = (answer: Answer) => void;

interface Waiting extends Who {
  id: string;
  /** The connection that asked. */
  by: object;
  reply: Reply;
  end: number;
  last: number;
  /** The session has dealt with the line about it. */
  told: boolean;
  why: string;
  announced?: { entry?: string; away: boolean; countsFrom?: number };
  /** The user has heard or could read the whole announcement once. */
  known: boolean;
  /** An announcement that a lost connection interrupted. The rest of it may still be played. */
  broken?: string | undefined;
  wasLost: boolean;
  fineSince?: number | undefined;
}

export class Restart {
  private waiting?: Waiting;
  private backs: { id: string; by: object; reply: Reply; until?: number }[] = [];
  /** The sentence about the failure that is being said. */
  private telling?: string | undefined;
  private tries = 0;
  /** Some of it was perhaps heard, and then it was cut. */
  private wasBegun = false;
  private fineSince?: number | undefined;
  private readonly ended = new Map<string, Answer>();

  constructor(
    private readonly site: Site,
    private mark?: Mark,
  ) {
    // The hub is new, so the session isn't in the call yet. If it is still there, it opens it again.
    if (mark && mark.left === undefined) this.mark = { ...mark, left: site.now() };
  }

  /** The session that is to come back. */
  awaited(): string | undefined {
    return this.mark?.failed ? undefined : this.mark?.address;
  }

  /** For the page, until a session has the call. */
  hasFailed(): boolean {
    return this.mark?.failed === true;
  }

  knows(id: string): boolean {
    return this.waiting?.id === id || this.mark?.id === id || this.ended.has(id);
  }

  /** `userSaid`: the user wants it without any waiting. In what words is never handed over. */
  begin(who: Who, by: object, reply: Reply, userSaid = false): void {
    if (this.waiting || (this.mark && !this.mark.failed))
      return reply({ state: "over", why: "a restart is already running" });
    const now = this.site.now();
    const id = `r-${randomBytes(4).toString("hex")}`;
    this.waiting = {
      ...who,
      id,
      by,
      reply,
      end: now + GIVE_UP_MS,
      last: now + LAST_MS,
      told: false,
      why: "not dealt with",
      known: false,
      wasLost: false,
    };
    this.site.log("restart.begin", { restart: id, forced: userSaid });
    if (userSaid) {
      this.site.write(AT_ONCE);
      return this.go(this.waiting);
    }
    this.tell();
  }

  /** `notEnded`: whoever holds the `go` hasn't ended the session. */
  cancel(id: string, notEnded: boolean): Answer {
    if (this.waiting?.id === id) {
      this.stop({ state: "over", why: "cancelled" });
      return { state: "cancelled" };
    }
    if (this.mark?.id !== id) return this.ended.get(id) ?? { state: "over", why: "unknown" };
    if (!notEnded) return { state: "too-late", why: "the session is being ended already" };
    this.site.write("The restart didn't happen.");
    this.finish({ state: "over", why: "cancelled" });
    return { state: "cancelled" };
  }

  back(id: string, by: object, reply: Reply): void {
    const answer = this.ended.get(id);
    if (answer) return reply(answer);
    // The script may have started it once more, so it gets the same time again.
    const until = this.mark?.failed ? { until: this.site.now() + FAILED_MS } : {};
    this.backs.push({ id, by, reply, ...until });
  }

  /** The program that asked has ended: nobody would get the answer. */
  askerGone(by: object): void {
    this.backs = this.backs.filter((b) => b.by !== by);
    if (this.waiting?.by === by) this.stop({ state: "over", why: "whoever asked for it has gone" });
  }

  // --- What happens in the call ---

  /** A session has opened the call. */
  opened(who: Who): void {
    if (this.waiting && this.waiting.address !== who.address)
      this.stop({ state: "over", why: "another session has the call" });
    if (this.waiting && this.waiting.pid !== who.pid)
      this.stop({ state: "over", why: "the session was restarted already" });
    if (!this.mark) return;
    const isBack = this.mark.address === who.address;
    // Whatever the user has heard or read of it isn't true any more. One that only waited has been taken back.
    if (this.mark.told || this.wasBegun || this.telling !== undefined)
      this.site.write(isBack ? IS_BACK : ANOTHER);
    this.telling = undefined;
    this.wasBegun = false;
    if (!isBack) return this.finish({ state: "over", why: "another session has the call" });
    if (this.mark.pid !== who.pid) return this.finish({ state: "back" });
    if (this.mark.failed) return this.finish({ state: "over", why: "the old process is back" });
    this.keep({ ...this.mark, left: undefined });
  }

  left(): void {
    if (this.waiting) this.stop({ state: "over", why: "the session has gone from its call" });
    if (this.mark && this.mark.left === undefined)
      this.keep({ ...this.mark, left: this.site.now() });
  }

  closed(): void {
    const answer: Answer = { state: "over", why: "the session has left the call" };
    if (this.waiting) this.stop(answer);
    if (this.mark) this.finish(answer);
  }

  /** Told at once, since the page can be back before the next tick, or join anew before the loss is reported. */
  pageLost(): void {
    if (!this.waiting) return;
    this.beginAgain(this.waiting);
    this.waiting.wasLost = true;
  }

  /** The session's watcher is there, perhaps a new one. It knows the line by its id. */
  tell(): void {
    if (this.waiting && !this.waiting.told)
      this.site.tellSession({ type: "restart.soon", restart: this.waiting.id });
  }

  told(id: unknown): void {
    if (this.waiting && this.waiting.id === id) this.waiting.told = true;
  }

  /** How a reply ended. `doubted`: played to its end, but perhaps not heard. */
  replyEnded(entry: string, state: string, doubted = false): void {
    if (this.telling === entry) {
      this.telling = undefined;
      if (state === "cut") this.wasBegun = true;
      // Whatever became of its sound, the text stands on the page. Taken back it doesn't count, nor if the
      // user was away: they hear it when they are back.
      const isAway = state !== "heard" && this.site.audience() !== "here";
      if (state !== "withdrawn" && !isAway) this.toldFailure();
      return;
    }
    const w = this.waiting;
    // It doesn't count for the restart, but the user knows it now, so it is said again only shortly.
    if (w?.broken === entry && state === "heard" && !doubted) w.known = true;
    if (!w?.announced || w.announced.entry !== entry) return;
    const now = this.site.now();
    if (state === "heard" && !doubted) w.announced.countsFrom = now;
    // The voice is down, or nobody knows whether it was heard, but the text stands on the page.
    else if ((state === "failed" || doubted) && this.site.audience() === "here")
      w.announced.countsFrom = now + READ_MS;
    else return void (w.announced = undefined);
    w.known = true;
  }

  tick(): void {
    if (this.waiting) this.look(this.waiting);
    if (this.mark) this.lookAtMark(this.mark);
  }

  // --- The rule ---

  private look(w: Waiting): void {
    const now = this.site.now();
    const audience = this.site.audience();
    this.extend(w, audience, now);
    if (now >= Math.min(w.end, w.last)) return this.stop({ state: "not-now", why: w.why });
    if (w.announced?.away && audience === "here") w.announced = undefined;
    if (this.isLost(audience, now)) this.beginAgain(w);
    const why = this.blockedBy(w);
    if (why) {
      w.why = why;
      w.fineSince = undefined;
      return;
    }
    w.fineSince ??= now;
    const from = w.announced?.countsFrom;
    if (from === undefined || now - from >= FRESH_MS) return this.announce(w, audience, now);
    w.why = "not heard";
    if (now < from || now - w.fineSince < QUIET_MS) return;
    this.go(w);
  }

  /** They may be talking on the move, so nothing that was heard before counts. */
  private beginAgain(w: Waiting): void {
    w.broken = w.announced?.entry ?? w.broken;
    w.announced = undefined;
    w.fineSince = undefined;
  }

  private blockedBy(w: Waiting): string | undefined {
    const why = this.badMoment();
    if (why) return why;
    if (!this.site.idle()) return "working";
    if (!w.told || this.site.unread() > 0) return "not dealt with";
    if (this.site.replies() > 0) return w.announced ? "not heard" : "a reply isn't over";
    return undefined;
  }

  /** Why this is no moment to say anything, whoever says it. */
  private badMoment(): string | undefined {
    const now = this.site.now();
    const page = this.site.page();
    // The link reports a lost page only after 15 seconds. Until then it would look like silence.
    if (page && now - Math.min(page.seenAt, page.soundAt ?? now) > SILENT_MS)
      return "connection lost";
    if (this.isLost(this.site.audience(), now)) return "connection lost";
    if (this.site.talking()) return "talking";
    if (page && page.behindMs > BEHIND_MS) return "speech is behind";
    return undefined;
  }

  private isLost(audience: Audience, now: number): boolean {
    return typeof audience === "object" && !audience.left && now - audience.since < LOST_MS;
  }

  /** It may be a reload. */
  private hasJustLeft(audience: Audience, now: number): boolean {
    return typeof audience === "object" && audience.left && now - audience.since < LEFT_MS;
  }

  /** Somebody whose connection is lost gets the time to come back, and then everything begins again. */
  private extend(w: Waiting, audience: Audience, now: number): void {
    if (typeof audience === "object" && !audience.left) {
      w.wasLost = true;
      w.end = Math.max(w.end, audience.since + LOST_MS + FRESH_MS);
    } else if (w.wasLost && audience === "here") {
      w.wasLost = false;
      w.end = Math.max(w.end, now + GIVE_UP_MS);
    }
  }

  private announce(w: Waiting, audience: Audience, now: number): void {
    w.why = "not heard";
    const text = w.known ? AGAIN : FIRST;
    if (audience === "here" && !this.site.quiet()) {
      if (now - (w.fineSince ?? now) < PAUSE_MS) return;
      this.site.say(text, (entry) => {
        w.announced = { away: false, entry };
      });
      return;
    }
    if (this.hasJustLeft(audience, now) && !this.site.quiet()) return;
    // Nobody can hear it, so it is enough that it stands there.
    this.site.write(text);
    w.announced = { away: audience !== "here", countsFrom: now };
    w.known = true;
  }

  /** In one step: checked above, now marked and answered. The mark is on disk before anybody ends anything. */
  private go(w: Waiting): void {
    try {
      this.keep({ id: w.id, address: w.address, pid: w.pid, at: this.site.now() });
    } catch {
      // Such as a full disk. Without the mark nobody would know that it was planned.
      this.mark = undefined;
      try {
        this.site.store(undefined); // so that it isn't stored later either
      } catch {}
      return this.stop({ state: "not-now", why: "the mark can't be stored" });
    }
    this.waiting = undefined;
    this.site.log("restart.go", { restart: w.id });
    w.reply({ state: "go", restart: w.id });
  }

  private stop(answer: Answer & { why: string }): void {
    const w = this.waiting;
    if (!w) return;
    this.waiting = undefined;
    this.ended.set(w.id, answer);
    this.site.log("restart.stop", { restart: w.id, why: answer.why });
    w.reply(answer); // first, since what follows can fail with a full disk
    this.site.tellSession({ type: "restart.over", restart: w.id, why: answer.why });
    if (w.known) this.site.write("The restart was called off.");
  }

  private lookAtMark(mark: Mark): void {
    const now = this.site.now();
    if (mark.failed) return this.tellFailure(mark, now);
    if (mark.left === undefined) {
      if (now - mark.at < STILL_HERE_MS) return;
      this.site.write("The restart didn't happen.");
      return this.finish({ state: "over", why: "the session was not ended" });
    }
    if (now - mark.left < FAILED_MS) return;
    this.keep({ ...mark, failed: true });
    this.telling = undefined;
    this.tries = 0;
    this.wasBegun = false;
    this.site.log("restart.failed", { restart: mark.id });
    this.answerBacks(NOT_BACK);
  }

  /** Once, and not into what the user says. Nobody else tells them, since the session is gone. */
  private tellFailure(mark: Mark, now: number): void {
    const late = this.backs.filter(({ until }) => until !== undefined && now >= until);
    this.backs = this.backs.filter((b) => !late.includes(b));
    for (const { reply } of late) reply(NOT_BACK);
    if (this.telling !== undefined) return;
    const isAwake = now - (this.site.signAt() ?? -Infinity) < AWAKE_MS;
    if (mark.told && !(mark.asleep && isAwake)) return;
    if (this.badMoment() || this.site.replies() > 0) {
      this.fineSince = undefined;
      return;
    }
    this.fineSince ??= now;
    if (now - this.fineSince < PAUSE_MS) return;
    const audience = this.site.audience();
    if (this.hasJustLeft(audience, now) && !this.site.quiet()) return;
    this.fineSince = undefined;
    const keptMs = this.site.keptMs();
    const couldHear = audience === "here" && !this.site.quiet();
    if (couldHear && isAwake && this.tries++ < MOST_TRIES)
      return this.site.say(notBackYet(keptMs), (entry) => void (this.telling = entry));
    if (mark.told) return;
    this.site.write(notBackWritten(keptMs, now));
    this.toldFailure(couldHear && !isAwake);
  }

  /** On disk only once it is over: said twice after a restart of the hub is better than never. */
  private toldFailure(asleep = false): void {
    if (this.mark?.failed)
      this.keep({ ...this.mark, told: true, asleep: asleep ? true : undefined });
  }

  private keep(mark: Mark | undefined): void {
    this.mark = mark;
    this.site.store(mark);
  }

  private finish(answer: Answer): void {
    if (!this.mark) return;
    this.ended.set(this.mark.id, answer);
    this.site.log("restart.end", { restart: this.mark.id, state: answer.state });
    this.keep(undefined);
    this.answerBacks(answer);
  }

  private answerBacks(answer: Answer): void {
    const { backs } = this;
    this.backs = [];
    for (const { reply } of backs) reply(answer);
  }
}

const NOT_BACK: Answer = { state: "not-now", why: "the session has not come back" };
