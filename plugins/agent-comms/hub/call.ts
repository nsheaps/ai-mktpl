// One call: a page, a session, the history between them. Decisions about replies come from rule.ts;
// this file carries them out: first to disk, then to those who have to know.
import {
  type Frame,
  isObject,
  list,
  MAX_CONTENT,
  MAX_ENTRY,
  MAX_FRAME,
  name,
  optionalText,
  Refusal,
  size,
  text,
  whole,
} from "./frames";
import { isSpeech, type Entry, History, open } from "./history";
import type { Log } from "./log";
import { PageNotes } from "./page-note";
import { type Audience, Restart, type Site, type Who } from "./restart";
import * as rule from "./rule";
import { type Connection, type Session, type Sessions, watcherOf } from "./sessions";
import type { Sound, Stream } from "./sound";
import { triesOf } from "./tries";
import { type OwnVersion, type Version, versionOf } from "./versions";

/** At most one entry in this time says that something was not understood, since noise can cause it too. */
const UNCLEAR_MS = 60_000;
/** In a call that was opened as quiet: so long without a sign of the user, and it is quiet again. */
const NO_SIGN_MS = 60 * 60_000;
/** So long a new watcher is told again that the user is quiet after a refused reply. A restart may take two minutes. */
const QUIET_AGAIN_MS = 3 * 60_000;
/** So long recognition may fail before the session is told that words are missing. */
const MISSING_MS = 10_000;
/** Recognition that fails again and again: so long between two notes about it. */
const FAILING_AGAIN_MS = 5 * 60_000;
/** What was not understood within this time after a question may be the answer to it. */
const ANSWER_MS = 30_000;
/** An order to restart at once counts for so long after it was said. */
const ORDER_MS = 5 * 60_000;
/** After so long without a sign, a page no longer keeps others out of the call. */
const PAGE_SILENT_MS = 10_000;
/** So long nobody who only waits gets the place of a page whose connection is lost. On the move it often is. */
const PLACE_KEPT_MS = 60_000;
/** Of so many pages the call knows that they have lost their place. */
const MOST_OUT = 50;
/** Speech ends a piece after a second without speech. What it needs longer is not known to have been quiet. */
const PIECE_ENDS_MS = 1000;
/** Said alone, it is an order that is not to wait for more. */
const STOP = /^[^\p{L}\p{N}]*stop[^\p{L}\p{N}]*$/iu;
/** Typed text that begins like this ends the voice at once. To do so once too often does no harm. */
const HUSH =
  /^(?:(?!(?:don't|not|never) )\S+ ){0,2}(?:stop|quiet|silence|wait|pause|hold on)(?: |$)/;
const isHush = (typed: string): boolean =>
  HUSH.test(
    (
      typed
        .toLowerCase()
        .replaceAll("’", "'")
        .match(/[\p{L}\p{N}']+/gu) ?? []
    ).join(" "),
  );
/** What follows the words before within this time belongs to them. */
const CONTINUES_MS = 2_500;
const MOST_REPLY_CHARACTERS = 100_000;
const MOST_TYPED_CHARACTERS = 20_000;
const MOST_COMMENT_BYTES = 256 * 1024;
const MOST_ECHO_CHARACTERS = 1000;
/** 16,000 samples of 2 bytes in a second. */
const BYTES_PER_MS = 32;
/** One frame of the page's sound. */
const FRAME_MS = 100;
/** While somebody talks, state.json is written at least this often, which shows that the hub is alive. */
const TALKING_MS = 4000;
const PERSON = "p-1";
/** Words that are older than this when the page joins are late, whatever has happened since. */
const LATE_MS = 60_000;
/** So long words and notes wait for the session. */
export const KEEP_WAITING_MS = 7 * 24 * 60 * 60 * 1000;
const TASK_STATES = ["done", "doing", "next", "hold", "blocked", "paused"];

export interface Page {
  /** The `id` of its `page.join`. */
  request: unknown;
  id: string;
  name: string;
  stream: string;
  mic: "open" | "muted" | "push";
  back: boolean;
  /** What it said when it joined about a reply that was playing, and about sound that it still has. */
  joined: Pick<Extract<rule.Event, { type: "page-here" }>, "heard" | "kept">;
  seenAt: number;
  /** When sound last came. Not set until then: a page without a microphone never sends any. */
  soundAt?: number;
}

/** What a call needs from the process around it. */
export interface Around {
  now(): number;
  /** So long the user must be quiet before the session gets their words. */
  finishedMs: number;
  /**
   * So long a session that has gone without a word counts as restarting, and what is said is kept for it. Read
   * anew each time, so it may be changed while the hub runs.
   */
  listenMs: number;
  log: Log;
  sound: Sound;
  sessions: Sessions;
  /** The hub's own. */
  version: OwnVersion;
  toPage(page: string, call: string, frame: Frame): void;
  toSpeech(frame: Frame): void;
  /** Whether a speech process is connected. */
  hasSpeech(): boolean;
  /** A speech process is there, but it can't recognise anything at the moment. */
  isHearingDown(): boolean;
  /** No reply can be spoken, and that is not about to change. Hearing alone doesn't count. */
  isVoiceDown(): boolean;
  speech(): "ready" | "starting" | "down";
  /** What speech says about its state, for the page. */
  speechText(): string | undefined;
  /** The engine that recognises and the voice that speaks, where speech has said so. */
  speechWith(): { engine?: string; voice?: string };
}

/** Something was said while recognition fails. Its sound is kept and tried again. */
interface Missing {
  /** When it was said, by the clock of the page. */
  since: number;
  noticedAt: number;
  /** The last sound of each stream that came while it failed. */
  through: Map<string, number>;
  told: boolean;
  /** Words came of it after all. */
  words: boolean;
}

interface Making {
  text: string;
  form: "spoken" | "written";
  read: number;
  /** Whether the rule knows of it. */
  given: boolean;
  /** All of its sound so far. If the connection is lost, the page needs the rest once more. */
  frames: Frame[];
  /** The page gets it as it comes. */
  begun: boolean;
  /** Said by the hub itself, not by the session. */
  byHub: boolean;
}

const lengthOf = ({ pcm }: Frame): number =>
  typeof pcm === "string" ? Buffer.byteLength(pcm, "base64") / BYTES_PER_MS : 0;

/** The frames of a reply from this millisecond on. The first one says where in the reply it is. */
function soundFrom(frames: Frame[], ms: number): Frame[] {
  let from = 0;
  let first = 0;
  while (first < frames.length - 1 && from + lengthOf(frames[first] as Frame) <= ms)
    from += lengthOf(frames[first++] as Frame);
  return frames.slice(first).map((frame, i) => (i === 0 ? { ...frame, from } : frame));
}

/** How far the page has played a reply. `null`: it was playing none. Older pages say nothing. */
function playedBefore({ heard }: Frame): Page["joined"]["heard"] {
  if (heard === undefined || heard === null) return heard;
  if (typeof heard !== "object") throw new Refusal("bad-frame", "`heard` has to be an object.");
  const frame = heard as Frame;
  return {
    entry: name(frame, "entry"),
    ms: whole(frame, "ms"),
    end: frame.end === true,
    stopped: frame.stopped === true,
  };
}

/** Why the user may not have heard a reply that was played to its end. */
const DOUBTS = ["hidden", "stopped", "delay", "devices"];
/** With the phone in a pocket it is nearly every reply. */
const MOST_DOUBTS = 20;

/** What isn't known is left out: to lose the frame would be worse. */
const doubtsOf = ({ end, doubt }: Frame): string[] =>
  end === true && Array.isArray(doubt) ? DOUBTS.filter((why) => doubt.includes(why)) : [];

export class Call {
  page?: Page;
  session?: Session;
  /** The session has opened the call and its connection still stands. */
  private attached = false;
  /** The session has closed the call, and its last reply is still being said. */
  private closing = false;
  private leftAt: number;
  /** The last words before the session's process opened the call. An order among them is an old one. */
  private wordsBefore = { pid: 0, seq: 0 };
  /** When words came, or were said before the page's last join, that can order a restart. By the hub's clock. */
  private readonly cameAt = new Map<number, number>();
  private voice = "default";
  private sessionName?: string;
  /** Of the plugin that opened the call, and of the page that joined last, also after it has gone. */
  readonly versions: { session: Version; page?: Version } = { session: {} };
  private readonly history: History;
  /** A planned restart of the session. */
  readonly restart: Restart;
  /** The user has hung up or closed the page. Otherwise a page that is gone has lost its connection. */
  private hungUp = false;
  /** The page whose connection was lost. Only this one can go on with a reply. */
  private lostPage?: string | undefined;
  /** By page: the last request it joined with. Asked once more, that one must not take the place back. */
  private readonly outRequests = new Map<string, unknown>();
  private readonly pageNotes = new PageNotes();
  /** By reply, from the page's last word on it until its end is stored. */
  private doubts = new Map<string, string[]>();
  private state: rule.State;
  private making = new Map<string, Making>();
  private live = new Map<string, string>();
  /** When each utterance that is not over began. */
  private readonly begun = new Map<string, number>();
  private unclearAt?: number;
  private missing?: Missing;
  private toldFailingAt?: number;
  /** The newest words of the user when the session was last told that something was not understood. */
  private unclearAfter?: number;
  private toldAfterStart = false;
  /** The watcher that has heard that the user is quiet after a refused reply. */
  private toldQuiet?: { watch: Connection; since: number } | undefined;
  private notedAt = 0;
  private shown = "";
  /** When the last session or page was here. */
  usedAt: number;
  private readonly startedAt: number;

  constructor(
    readonly id: string,
    folder: string,
    private readonly around: Around,
  ) {
    this.usedAt = this.leftAt = this.startedAt = around.now();
    this.history = new History(folder);
    const { session, leftAt } = this.history.state;
    // On disk, so that it has an end also if the hub restarts again and again. A clock may have been set back.
    if (leftAt !== undefined) this.leftAt = Math.min(leftAt, this.leftAt);
    else if (session)
      try {
        this.history.setState({ leftAt: this.leftAt }, this.leftAt);
      } catch {
        // Such as a full disk. Then it counts from the next start, but the call can be opened.
      }
    const old = !this.history.isNew;
    // A call that nobody has used for so long is there again, but what waited in it isn't news any more.
    const before = around.now() - KEEP_WAITING_MS;
    const unheard = this.history.recover(before);
    // Before anything is handed over: `deliver` asks it.
    this.restart = new Restart(this.siteOfRestart(), this.history.state.restart);
    this.history.expire(before);
    for (const entry of this.history.notQueued) this.queueWords(entry, false, {}, []);
    // Whoever was speaking when the hub ended may still be at it.
    const kept = this.history.outbox
      .all()
      .find(({ sent, frame }) => !sent && frame.type === "words" && frame.text && !frame.typed);
    this.state = rule.initial({
      now: around.now(),
      finishedMs: around.finishedMs,
      ...(kept ? { keptFrom: Number(kept.key) } : {}),
      unheard,
      lastWords: this.newestWords(),
      quiet: this.history.state.quiet,
      refused: this.history.state.refused === true,
      // No session is in it yet, and nothing plays.
      lastUntil: around.now(),
      // After a restart of the hub the page is likely to be back in a moment.
      ...(old ? { pageGoneAt: around.now() } : {}),
    });
    if (around.hasSpeech()) this.event({ type: "speech-here" });
  }

  // --- The session ---

  /**
   * For a session that has the code only because it was started from within another one, and that nobody has asked
   * to open the call: it takes the call from nobody, not even from a session that a planned restart is to bring back.
   */
  refuseInherited(session: Session): void {
    const { restart, history } = this;
    const owner = this.session?.address ?? history.state.session?.id ?? restart.awaited();
    if (owner === undefined || owner === session.address) return;
    if (this.attached) throw new Refusal("busy", "Another session is in this call.");
    if (restart.awaited())
      throw new Refusal("busy", "The session of this call is being restarted.", { wait: true });
  }

  open(
    session: Session,
    voice: string | undefined,
    sessionName: string | undefined,
    quiet = false,
  ): Frame {
    if (this.session && this.session !== session && this.attached) {
      this.toSession({
        type: "call.lost",
        call: this.id,
        to: sessionName ?? this.around.sessions.nameOf(session),
      });
      // The refused reply was the other one's, unless it is the same one, resumed before its process ended.
      if (this.session.address !== session.address) this.event({ type: "refused-over" });
    }
    if (this.wordsBefore.pid !== session.pid)
      this.wordsBefore = { pid: session.pid, seq: this.newestWords() };
    this.session = session;
    this.attached = true;
    this.closing = false;
    if (this.missing) this.missing.told = false;
    this.toldFailingAt = undefined;
    this.event({ type: "session-here" });
    this.voice = voice ?? "default";
    this.sessionName = sessionName;
    this.history.setSession(this.sessionWho(), this.around.now());
    if (quiet) this.askQuiet();
    // Whoever is there now may open it as a usual call again. In a quiet night, only the user ends that.
    else if (this.history.state.asked && !this.history.state.quiet)
      this.history.setState({ asked: false }, this.around.now());
    this.restart.opened(whoIs(session));
    this.around.log.write("call.open", { call: this.id, session: session.address });
    return { call: this.id, read: this.history.read };
  }

  /** What follows after the answer to `call.open`. */
  opened(): void {
    this.sayWhoIsHere();
    this.sayMic();
    // What was not heard before a restart of the hub is told now, whether or not a page is there.
    if (!this.toldAfterStart) this.event({ type: "tell" });
    this.toldAfterStart = true;
    this.deliver();
    this.show();
    this.showTasks();
    this.note();
  }

  isWith(session: Session): boolean {
    return this.session === session && this.attached;
  }

  close(): void {
    this.around.log.write("call.close", { call: this.id });
    this.attached = false;
    this.closing = true;
    // Ends the call at once if nothing is being said.
    this.event({ type: "session-gone" });
    this.event({ type: "refused-over" });
    this.restart.closed();
    // Its last reply is still being said. If the hub ends meanwhile, the next one must not wait for this session.
    if (this.closing) this.history.setSession(undefined, this.around.now(), this.around.now());
  }

  private closed(): void {
    this.closing = false;
    this.session = undefined;
    this.history.setSession(undefined, this.around.now(), this.around.now());
    this.show();
  }

  /** The session's connection has ended without `call.close`. */
  sessionGone(): void {
    this.attached = false;
    this.leftAt = this.around.now();
    this.event({ type: "session-gone" });
    this.restart.left();
    this.show();
    this.history.setState({ leftAt: this.leftAt }, this.leftAt);
  }

  // --- A planned restart ---

  /** Why these words aren't an order to restart now. They come again after each restart, so they must not count twice. */
  whyNoOrder(seq: number): string | undefined {
    const entry = this.history.words().find((e) => e.seq === seq);
    if (!entry?.text) return `there are no words #${seq}`;
    if (entry._late) return `#${seq} came late`;
    if (seq <= this.wordsBefore.seq) return `#${seq} is from before the session's last start`;
    const cameAt = this.cameAt.get(seq);
    if (cameAt === undefined)
      return `#${seq} is too long ago, or was heard while the call was quiet or before a lost connection`;
    if (this.around.now() - cameAt > ORDER_MS) return `#${seq} is too long ago`;
    return undefined;
  }

  /** Not what is heard in a quiet night: that may be a television. Nor what may be of any age. */
  private mayOrder(entry: Entry, saidAt: number | undefined, stream: Stream | undefined): void {
    if (this.history.state.quiet && !entry.typed) return;
    if (entry._through !== undefined && entry._through <= (stream?.before ?? -1)) return;
    const now = this.around.now();
    // On a slow connection an order may have been on its way for a while.
    const isOlder = saidAt !== undefined && stream?.joined && saidAt < stream.joined.page;
    const at = isOlder ? this.hubTime(saidAt, stream) : now;
    for (const [seq, came] of this.cameAt) if (now - came > 2 * ORDER_MS) this.cameAt.delete(seq);
    this.cameAt.set(entry.seq as number, at);
  }

  private siteOfRestart(): Site {
    const { around, history } = this;
    return {
      now: () => around.now(),
      audience: () => this.audience(),
      quiet: () => history.state.quiet,
      // Sound of an earlier page can still be waiting, too.
      talking: () =>
        history.state.talking ||
        around.sound
          .ofCall(this.id)
          .some(({ id, frames }) => id !== this.page?.stream && frames.length > 0),
      idle: () => this.session?.state === "idle",
      unread: () => history.outbox.size + (this.owesQuiet() ? 1 : 0),
      replies: () => this.making.size,
      signAt: () => history.state.signAt,
      keptMs: () =>
        this.sessionIs() === "nobody" ? 0 : this.leftAt + around.listenMs - around.now(),
      page: () => {
        const { page } = this;
        const stream = around.sound.get(page?.stream);
        if (!page || !stream) return undefined;
        return {
          seenAt: page.seenAt,
          // Without a session the page sends no sound any more, although its microphone stays on.
          ...(page.mic === "open" && this.sessionIs() !== "nobody"
            ? { soundAt: page.soundAt }
            : {}),
          behindMs: (stream.last - stream.done) * FRAME_MS,
        };
      },
      say: (words, taken) => {
        const { entry } = this.say({ text: words, read: this.state.lastWords }, true);
        taken(entry as string);
        this.said(entry as string);
      },
      write: (words) => void this.onlyWritten(words, undefined),
      tellSession: (frame) => watcherOf(this.session, "watch")?.send({ ...frame, call: this.id }),
      store: (restart) => history.setState({ restart }, around.now()),
      log: (event, fields) => around.log.write(event, { call: this.id, ...fields }),
    };
  }

  private audience(): Audience {
    if (this.page) return "here";
    const { pageGoneAt } = this.state;
    return typeof pageGoneAt === "number" ? { since: pageGoneAt, left: this.hungUp } : "never";
  }

  // --- A quiet night ---

  /** At once only if the user has not been in this call, so that a restart in the morning doesn't silence it. */
  private askQuiet(): void {
    const { quiet, used, signAt } = this.history.state;
    const now = this.around.now();
    this.history.setState({ asked: true, signAt: signAt ?? now }, now);
    if (!quiet && !used) this.beQuiet();
  }

  /** Whoever has said and done nothing for so long may have fallen asleep. */
  private quietAgain(): void {
    const { asked, quiet, signAt } = this.history.state;
    if (!asked || quiet || rule.isTalking(this.state)) return;
    if (this.around.now() - (signAt ?? this.startedAt) >= NO_SIGN_MS) this.beQuiet();
  }

  private beQuiet(): void {
    const now = this.around.now();
    this.history.setState({ quiet: true, quietAt: now, used: false }, now);
    this.around.log.write("quiet", { call: this.id, on: true });
    this.event({ type: "quiet" });
    this.toPage({ type: "quiet", on: true });
  }

  /** The user has spoken or done something, so the call is not quiet, or not any more. */
  private isUsed(): void {
    const { quiet } = this.history.state;
    const now = this.around.now();
    this.history.setState({ quiet: false, used: true, signAt: now }, now);
    if (!quiet) return;
    this.around.log.write("quiet", { call: this.id, on: false });
    this.toPage({ type: "quiet", on: false });
  }

  /** What the page sees of its own sound, only for the log. */
  pageNote(frame: Frame, page: string): void {
    const fields = this.pageNotes.take(frame, this.around.now());
    if (fields) this.around.log.write("page.note", { call: this.id, page, ...fields });
  }

  /** The user has clicked, touched or pressed a key on the page. */
  here(): void {
    this.isUsed();
    this.event({ type: "back" });
  }

  /** What a script reads before it restarts the session. */
  private note(): void {
    const now = this.around.now();
    // Sound that waits for a speech process can be the middle of a sentence too.
    const waits =
      !this.around.hasSpeech() &&
      this.around.sound.ofCall(this.id).some((s) => s.frames.length > 0);
    const talking = rule.isTalking(this.state) || waits;
    const unread = this.history.outbox.size;
    const { state } = this.history;
    const isOld = talking && now - this.notedAt >= TALKING_MS;
    if (talking === state.talking && unread === state.unread && !isOld) return;
    this.notedAt = now;
    this.history.setState({ talking, unread }, now);
  }

  /** `byHub`: the session hasn't written it, so nothing about it is ever told to the session. */
  say(frame: Frame, byHub = false): Frame {
    const content = text(frame, "text");
    const spoken = optionalText(frame, "spoken");
    const read = whole(frame, "read");
    const key = optionalText(frame, "key");
    const before = key === undefined ? undefined : this.history.withKey(key);
    if (before)
      return {
        seq: before.seq,
        entry: before.id,
        ...(before._nobody ? { nobody: true } : {}),
        ...(before._quiet ? { quiet: true } : {}),
      };
    if (Math.max(content.length, spoken?.length ?? 0) > MOST_REPLY_CHARACTERS)
      throw new Refusal("too-large", "A reply may have 100,000 characters at most.");
    if (size(content) + size(spoken ?? "") > MAX_ENTRY)
      throw new Refusal("too-large", "A reply may have 700 KiB at most.");
    if (spoken?.trim() === "") return this.onlyWritten(content, key);
    // In a quiet night nothing is said anyway, so nobody is interrupted.
    const isSpeaking = !this.history.state.quiet && rule.isSpeaking(this.state, this.around.now());
    if (isSpeaking || rule.isStale(this.state, read)) {
      const holding = isSpeaking || this.state.kept !== undefined;
      if (holding) {
        this.toldQuiet = undefined;
        this.event({ type: "refused" });
      }
      throw new Refusal(
        "stale",
        isSpeaking ? "The user is still talking." : "The user has said something new.",
        { words: this.wordsAfter(read), ...(holding ? { holding: true } : {}) },
      );
    }
    const seq = this.history.number();
    const id = `e-${seq}`;
    const { quiet } = this.history.state;
    const nobody = !quiet && rule.isEmpty(this.state, this.around.now());
    const entry: Entry = {
      id,
      seq,
      at: this.around.now(),
      who: this.sessionWho(),
      kind: "reply",
      text: content,
      ...(spoken === undefined ? {} : { spoken }),
      state: quiet ? "withdrawn" : nobody ? "failed" : "waiting",
      ...(quiet ? { heard: 0, _quiet: true } : {}),
      ...(nobody ? { _nobody: true } : {}),
      ...(key === undefined ? {} : { _key: key }),
      ...(byHub ? { _told: true, _byHub: true } : {}),
    };
    this.store(entry);
    if (quiet) {
      const what = { entry: id, text: spoken ?? content, read };
      this.event({ type: "say", ...what, ...(byHub ? { byHub } : {}) });
      return { seq, entry: id, quiet: true };
    }
    if (!nobody)
      this.making.set(id, {
        text: spoken ?? content,
        form: spoken === undefined ? "written" : "spoken",
        read,
        frames: [],
        given: false,
        begun: false,
        byHub,
      });
    return { seq, entry: id, ...(nobody ? { nobody: true } : {}) };
  }

  /** What the session is told when it asks how things are. */
  status(): Frame {
    const talking = rule.isSpeaking(this.state, this.around.now());
    const { spokeAt } = this.state;
    return { talking, ...(talking || spokeAt === undefined ? {} : { quietSince: spokeAt }) };
  }

  /** A reply was refused, and the watcher that is there now has not heard what came of it. */
  private owesQuiet(): boolean {
    const watch = watcherOf(this.session, "watch");
    return this.state.refused && (!watch || watch !== this.toldQuiet?.watch);
  }

  /**
   * The session waits for words after a refusal, but none have come. There is no receipt for this, so a new
   * watcher is told again for a while, unless a reply is taken or words are handed over first. Whoever still
   * says nothing after that has decided so.
   */
  private tellQuiet(): void {
    const watch = watcherOf(this.session, "watch");
    const now = this.around.now();
    const since = this.toldQuiet?.since;
    if (this.state.refused && since !== undefined && now - since >= QUIET_AGAIN_MS)
      this.event({ type: "refused-over" });
    if (!watch || !this.attached || !this.owesQuiet() || !rule.isQuietDue(this.state, now)) return;
    this.toldQuiet = { watch, since: since ?? now };
    const { spokeAt, lastWords } = this.state;
    watch.send({ type: "user.quiet", call: this.id, at: spokeAt ?? now, read: lastWords });
  }

  /** Nobody hears it, so it is there at once, whoever is listening and whatever has been said since. */
  private onlyWritten(content: string, key: string | undefined): Frame {
    if (!content.trim()) throw new Refusal("bad-frame", "This reply is empty.");
    // It knew that the user is quiet, and chose to write.
    if (this.toldQuiet) this.event({ type: "refused-over" });
    const seq = this.history.number();
    const id = `e-${seq}`;
    this.store({
      id,
      seq,
      at: this.around.now(),
      who: this.sessionWho(),
      kind: "reply",
      text: content,
      spoken: "",
      state: "shown",
      ...(key === undefined ? {} : { _key: key }),
    });
    return { seq, entry: id };
  }

  /** What follows after the answer to `say`: the rule gets the reply, once. */
  said(entry: string): void {
    const making = this.making.get(entry);
    const found = this.history.get(entry);
    if (!making || !found || making.given) return;
    making.given = true;
    const { text: words, read, byHub } = making;
    this.event({ type: "say", entry, text: words, read, ...(byHub ? { byHub } : {}) });
    this.withoutSpeech();
  }

  private withoutSpeech(): void {
    if (this.around.isVoiceDown()) this.event({ type: "speech-down" });
  }

  /** From this number on, everything waits until the user has finished. */
  private keptFrom(): number {
    return this.state.kept?.from ?? Number.POSITIVE_INFINITY;
  }

  /** Without those that are kept: half a sentence would be answered too early. */
  private wordsAfter(read: number): Frame[] {
    const found: Frame[] = [];
    let bytes = 0;
    // By number, not by time: what was said before typed text can be recognised after it.
    const newest = this.history.words().sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    for (const { seq, text: said, who, at, typed, _late: late } of newest) {
      if ((seq ?? 0) <= read) break;
      if ((seq ?? 0) >= this.keptFrom()) continue;
      const marks = {
        ...(typed ? { typed } : {}),
        ...(late ? { late } : {}),
        ...(this.isRepeated(seq as number) ? { repeated: true } : {}),
      };
      const doubt = this.history.outbox.get(String(seq))?.frame.doubt;
      const words = { seq, text: said, who, at, ...marks, ...(doubt ? { doubt } : {}) };
      bytes += size(words);
      if (bytes > MAX_CONTENT) break;
      found.unshift(words);
    }
    return found;
  }

  /** The session had these words before its restart, dealt with or not. A "yes" among them confirms nothing now. */
  private isRepeated(seq: number): boolean {
    const { outbox } = this.history;
    const key = String(seq);
    if (outbox.get(key)) return outbox.isRepeated(key, watcherOf(this.session, "watch"));
    return seq <= this.wordsBefore.seq;
  }

  addHistory(frame: Frame): void {
    const entries = list(frame, "entries", 200).map((given): Entry => {
      const id = name(given, "id");
      if (this.history.get(id)?.seq !== undefined)
        throw new Refusal("bad-frame", "An entry of this call can't be replaced.");
      if (!isObject(given.who)) throw new Refusal("bad-frame", 'The field "who" is missing.');
      const kind = text(given, "kind");
      if (kind !== "words" && kind !== "reply")
        throw new Refusal("bad-frame", '"kind" is "words" or "reply".');
      return {
        id,
        at: whole(given, "at"),
        ...(given.end === undefined ? {} : { end: whole(given, "end") }),
        who: {
          id: name(given.who, "id"),
          name: name(given.who, "name"),
          kind: name(given.who, "kind"),
        },
        kind,
        text: text(given, "text"),
        ...(given.state === undefined ? {} : { state: text(given, "state") }),
        ...(given.heard === undefined ? {} : { heard: whole(given, "heard") }),
      };
    });
    if (entries.some((entry) => size(entry) > MAX_ENTRY))
      throw new Refusal("too-large", "An entry may have 700 KiB at most.");
    this.history.put(...entries);
    for (const entry of entries) this.toPage({ type: "entry", entry: open(entry) });
  }

  confirm(seq: number): void {
    this.history.confirm(seq);
    this.note();
  }

  // --- The page ---

  join(frame: Frame, page: string): Frame {
    const stream = name(frame, "stream");
    const person = (optionalText(frame, "name") || "Guest").slice(0, 100);
    const heard = playedBefore(frame);
    const kept = frame.kept === undefined ? undefined : whole(frame, "kept");
    const now = this.around.now();
    const other = this.page && this.page.id !== page ? this.page : undefined;
    const isMoving = other !== undefined && frame.instead === true;
    this.mayJoin(frame, page, now - (other?.seenAt ?? 0) < PAGE_SILENT_MS ? other : undefined);
    // To the session it is like a reload: the user has neither hung up nor come anew.
    if (other) this.replacePage("elsewhere", isMoving);
    else if (this.page) this.leave();
    else {
      // One that is only away has lost its place all the same, else it would take it back without a press.
      const { holder } = this.history.state;
      if (holder !== undefined && holder !== page) this.markOut(holder, "elsewhere");
    }
    this.keepPlace({ holder: page });
    // It may have ended while the connection was lost. Only after `leave`, which also notes a loss that is news here.
    if (heard && this.lostPage === page) this.keepDoubts(heard.entry, frame.heard as Frame);
    this.page = {
      id: page,
      request: frame.id,
      name: person,
      stream,
      mic: frame.muted === true ? "muted" : "open",
      back: frame.back === true || isMoving,
      joined: heard !== undefined && this.lostPage === page ? { heard } : {},
      seenAt: now,
    };
    this.versions.page = versionOf(frame);
    this.lostPage = undefined;
    const done = this.history.through(stream);
    const joined = this.around.sound.join(stream, this.id, person, done, this.page.mic === "open");
    const clock = frame.clock === undefined ? undefined : whole(frame, "clock");
    joined.joined = clock === undefined ? undefined : { page: clock, hub: now };
    joined.before = clock === undefined ? kept : undefined;
    if (kept !== undefined && kept > joined.done) this.page.joined.kept = { stream, n: kept };
    const { version = "unknown" } = this.versions.page;
    this.around.log.write("page.join", { call: this.id, page, back: this.page.back, version });
    for (const one of triesOf(frame.tries, clock === undefined ? 0 : clock - now, now))
      this.around.log.fromOutside("page.try", { call: this.id, page, ...one });
    return this.joinAnswer(joined.done);
  }

  /**
   * Every page has the code, so each counts as the user and may take the place, whatever its name is. Only what
   * nobody has pressed for may not: a page that has lost its place would take it back again and again.
   */
  private mayJoin(frame: Frame, page: string, other: Page | undefined): void {
    const isPressed = frame.instead === true || (frame.back !== true && frame.waits !== true);
    const isOld = frame.id !== undefined && this.outRequests.get(page) === frame.id;
    const why = this.history.state.out?.[page];
    const who = other ? { who: other.name } : {};
    if (why && (isOld || !isPressed))
      throw new Refusal("busy", "This page has lost its place. It can join again after a press.", {
        same: true,
        why,
        ...who,
      });
    // Also if it has to wait now: after the press it may.
    if (why) this.isBackIn(page);
    // `same` is what the page looks at before it offers to join here instead.
    if (frame.instead !== true && (other || (frame.waits === true && this.keepsPlace(page))))
      throw new Refusal("busy", "Another page is in the call.", { same: true, ...who });
  }

  /** Another page is away, but may be back at any moment: lost, reloading, or the hub is new. */
  private keepsPlace(page: string): boolean {
    const { holder } = this.history.state;
    if (holder === undefined || holder === page) return false;
    const since = this.page ? this.page.seenAt : (this.state.pageGoneAt ?? this.startedAt);
    return this.around.now() - since < PLACE_KEPT_MS;
  }

  /** The session puts the page out, since the user has asked for it. Also one that is only away. */
  putOut(): boolean {
    const { holder } = this.history.state;
    if (this.page) this.replacePage("put-out", false);
    else if (holder === undefined) return false;
    else {
      this.markOut(holder, "put-out");
      this.keepPlace({ holder: undefined });
      this.lostPage = undefined;
      this.hungUp = true; // Nobody is waited for any more.
    }
    return true;
  }

  /** The page stops, and comes back only after a press there. What was said on it is still recognised. */
  private replacePage(why: "elsewhere" | "put-out", isMoving: boolean): void {
    const { id, request } = this.page as Page;
    this.toPage({ type: "page.replaced", why });
    this.markOut(id, why, request);
    this.leave(isMoving, why === "put-out");
  }

  private markOut(id: string, why: "elsewhere" | "put-out", request?: unknown): void {
    this.around.log.write("page.replaced", { call: this.id, page: id, why });
    const { [id]: _, ...others } = this.history.state.out ?? {};
    const out = Object.fromEntries(Object.entries({ ...others, [id]: why }).slice(-MOST_OUT));
    this.outRequests.delete(id);
    if (request !== undefined) this.outRequests.set(id, request);
    for (const known of this.outRequests.keys())
      if (!(known in out)) this.outRequests.delete(known);
    this.keepPlace({ out });
  }

  private isBackIn(page: string): void {
    const { [page]: _, ...out } = this.history.state.out ?? {};
    this.outRequests.delete(page);
    this.keepPlace({ out });
  }

  /** On disk, since a page that sleeps can wake up after a restart of the hub. */
  private keepPlace(changed: { out?: Record<string, string>; holder?: string | undefined }): void {
    try {
      this.history.setState(changed, this.around.now());
    } catch {
      // Such as a full disk. It holds until the hub ends, and nobody is kept out of the call for it.
    }
  }

  /**
   * The same request once more, since the page had no answer in time. If it were taken for a new join, a sentence
   * the user has begun meanwhile would be cut in two. A page that is back on a new connection asks anew.
   */
  isSameJoin(frame: Frame, page: string): boolean {
    return this.page?.id === page && frame.id !== undefined && this.page.request === frame.id;
  }

  /** Nothing is taken from the repeated request: the user may have muted since the first one. */
  joinedAgain(): Frame {
    const page = this.page as Page;
    page.seenAt = this.around.now();
    this.around.log.write("page.join", { call: this.id, page: page.id, again: true });
    return this.joinAnswer(
      this.around.sound.get(page.stream)?.done ?? this.history.through(page.stream),
    );
  }

  private joinAnswer(done: number): Frame {
    return {
      call: this.id,
      person: PERSON,
      done,
      can: ["page.note", "page.note.try", "played.doubt", "late"],
      ...(this.history.state.quiet ? { quiet: true } : {}),
    };
  }

  /** What follows after the answer to `page.join`, in this order. `again`: the session knows of it already. */
  joined(again = false): void {
    this.show(true);
    this.showTasks();
    this.toPage({ type: "history", call: this.id, ...this.history.portion(undefined, 100) });
    if (again) return;
    this.event({ type: "page-here", ...this.page?.joined });
    this.sayWhoIsHere();
    this.sayMic();
  }

  /** The page joins another call. As long as it is alive here, somebody else may be using its id. */
  leaveFor(call: string): void {
    if (this.page && this.around.now() - this.page.seenAt < PAGE_SILENT_MS) {
      this.around.log.write("page.elsewhere", { call: this.id, to: call });
      throw new Refusal("busy", "This page is in another call. It has to leave that one first.");
    }
    this.leave(false, true);
  }

  leave(reload = false, hungUp = false): void {
    const { page } = this;
    if (!page) return;
    this.hungUp = hungUp;
    this.around.log.write("page.gone", { call: this.id, page: page.id, reload });
    const stream = this.around.sound.get(page.stream);
    if (stream) stream.open = stream.held = false;
    // No more sound comes, so the utterance ends now.
    this.around.toSpeech({ type: "mic", stream: page.stream, open: false });
    const lost = !reload && !hungUp;
    this.lostPage = lost ? page.id : undefined;
    // A reload comes as `page.leave` too, but that page is only away.
    if (hungUp && !reload) this.keepPlace({ holder: undefined });
    if (lost) this.restart.pageLost();
    this.event({ type: "page-gone", lost });
    this.page = undefined;
    this.usedAt = this.around.now();
    this.show();
    this.toSession({
      type: "user.here",
      call: this.id,
      here: false,
      back: page.back,
      at: this.around.now(),
      ...(reload ? { reload: true } : {}),
    });
  }

  audio(frame: Frame): void {
    const stream = this.around.sound.get(frame.stream);
    if (!stream || stream.call !== this.id || stream.id !== this.page?.stream)
      throw new Refusal("bad-frame", "This stream has not joined.");
    if (this.page) this.page.soundAt = this.around.now();
    const n = whole(frame, "n");
    const at = whole(frame, "at");
    if (text(frame, "pcm").length > 64 * 1024)
      throw new Refusal("too-large", "Too much sound in one frame.");
    // Without a session nobody may listen: the sound is neither recognised nor kept.
    // What was recorded before still counts, however late it arrives.
    if (this.sessionIs() === "nobody" && at >= this.nobodySince()) return this.ignore(stream, n);
    if (this.around.sound.add(stream, n, frame)) this.around.toSpeech(frame);
  }

  private ignore(stream: Stream, n: number): void {
    // What was said while the session was only restarting is still brought to its end.
    if (stream.open) this.around.toSpeech({ type: "mic", stream: stream.id, open: false });
    this.around.sound.ignore(stream, n);
    this.toPage({ type: "audio.done", stream: stream.id, through: stream.done });
  }

  mic(frame: Frame): void {
    const { page } = this;
    if (!page) return;
    const isOpen = frame.open === true;
    const before = page.mic;
    // Before a reload the page only ends the utterance. The user has not muted anything.
    if (isOpen && before !== "open" && page.soundAt) page.soundAt = this.around.now();
    if (isOpen) page.mic = "open";
    else if (frame.why !== "reload") page.mic = frame.why === "push" ? "push" : "muted";
    const stream = this.around.sound.get(page.stream);
    const held = isOpen && frame.held === true;
    // Letting go ends the utterance, also if the microphone stays on. The next sound opens the stream again.
    const letGo = !held && stream?.held === true;
    if (stream) {
      stream.open = isOpen && !letGo;
      stream.held = held;
    }
    this.around.toSpeech({
      type: "mic",
      stream: page.stream,
      open: isOpen && !letGo,
      ...(held ? { held } : {}),
    });
    if (held) this.event({ type: "hold" });
    // The button counts as let go when the page says so, whether or not the microphone stays open.
    if (!held) {
      this.event({ type: "release", stream: page.stream, n: stream?.last ?? -1 });
      this.event({ type: "settled", stream: page.stream, through: stream?.done ?? -1 });
    }
    if (page.mic === before) return;
    this.show();
    if (page.mic === "muted" || before === "muted") this.sayMic();
  }

  played(frame: Frame): void {
    const ms = whole(frame, "ms");
    const entry = name(frame, "entry");
    this.keepDoubts(entry, frame);
    this.event({ type: "played", entry, ms, end: frame.end === true });
    const heard = rule.heardOf(this.state, entry);
    if (heard !== undefined) this.history.played(entry, heard);
  }

  portion(frame: Frame, to: "page" | "session"): Frame {
    const limit = frame.limit === undefined ? 100 : whole(frame, "limit");
    return {
      call: this.id,
      ...this.history.portion(
        optionalText(frame, "before"),
        Math.min(Math.max(limit, 1), 100),
        to === "session" ? this.keptFrom() : undefined,
        to === "session",
      ),
    };
  }

  /** The user has typed something. It counts like spoken words, and once, however often it is sent. */
  typed(frame: Frame, page: string): Frame {
    const key = `typed ${page} ${name(frame, "id")}`;
    const waiting = this.attached ? {} : { waiting: true };
    if (this.history.withKey(key)) return waiting;
    const content = text(frame, "text");
    if (!content.trim()) throw new Refusal("bad-frame", "This text is empty.");
    if (content.length > MOST_TYPED_CHARACTERS)
      throw new Refusal("too-large", "Typed text may have 20,000 characters at most.");
    const seq = this.history.number();
    const stream = this.around.sound.get(this.page?.stream);
    const sentAt = frame.at === undefined ? undefined : whole(frame, "at");
    const isLate = sentAt !== undefined && this.cameLate(sentAt, stream);
    const now = isLate && stream ? this.hubTime(sentAt, stream) : this.around.now();
    const entry: Entry = {
      id: `e-${seq}`,
      seq,
      at: now,
      end: now,
      who: { id: PERSON, name: this.page?.name ?? "Guest", kind: "person" },
      kind: "words",
      text: content,
      typed: true,
      ...(isLate ? { _late: true } : {}),
      _key: key,
    };
    this.mayOrder(entry, sentAt, stream);
    const utterance = `typed ${seq}`;
    const goOn = !isHush(content);
    this.event({ type: "final", utterance, seq, back: true, goOn }, { entry, continues: false });
    this.isUsed();
    return waiting;
  }

  /** An answer or comment on a task. Counts once, however often the page sends it. */
  comment(frame: Frame, page: string): Frame {
    const key = `${page} ${name(frame, "id")}`;
    const waiting = this.attached ? {} : { waiting: true };
    if (this.history.hasComment(key)) return waiting;
    const task = name(frame, "task");
    if (this.session?.tasks && !this.session.tasks.some((t) => t.id === task))
      throw new Refusal("gone", "This task is not there any more.");
    const said = optionalText(frame, "text");
    if (size(said ?? "") > MOST_COMMENT_BYTES)
      throw new Refusal("too-large", "The comment is too long.");
    const need = optionalText(frame, "need");
    const answer = optionalText(frame, "answer");
    this.here();
    // What was said before it goes first, or the session would confirm it unread.
    this.event({ type: "finished" });
    // The first thing after a quiet night: the session learns right before it what was not heard.
    if (this.state.later.length > 0) this.event({ type: "tell" });
    const seq = this.history.number();
    const now = this.around.now();
    this.history.addComment(key, seq, now, {
      type: "task.comment",
      seq,
      at: now,
      call: this.id,
      task,
      ...(need === undefined ? {} : { need }),
      ...(answer === undefined ? {} : { answer }),
      ...(said === undefined ? {} : { text: said }),
      who: this.personWho(this.page?.name ?? "Guest"),
    });
    this.deliver();
    this.note();
    return waiting;
  }

  // --- Speech ---

  heard(frame: Frame, stream: Stream): void {
    const utterance = name(frame, "utterance");
    switch (frame.type) {
      case "heard.sound":
        this.begun.set(utterance, whole(frame, "at"));
        return this.event({ type: "sound", utterance });
      case "heard.live": {
        const words = text(frame, "text");
        if (!words) return;
        this.live.set(utterance, words);
        this.toPage({ type: "live", who: PERSON, text: words });
        return this.event({ type: "live", utterance });
      }
      default: {
        const through = whole(frame, "through");
        const words = frame.type === "heard.final" ? text(frame, "text").trim() : "";
        // The same sound can be recognised twice after a restart. The second time doesn't count.
        if (words && through > stream.done)
          this.finalWords(frame, words, utterance, stream, through);
        else {
          const echo = frame.why === "echo" ? optionalText(frame, "text")?.trim() : undefined;
          if (echo && through > stream.done)
            this.history.addEcho(echo.slice(0, MOST_ECHO_CHARACTERS), this.around.now());
          else if (frame.maybe !== undefined && through > stream.done) {
            const perhaps = optionalText(frame, "perhaps")?.trim();
            // In a quiet night it is a noise.
            if (perhaps && !this.history.state.quiet)
              this.history.addPerhaps(perhaps.slice(0, MOST_ECHO_CHARACTERS), this.around.now());
            this.unclear(frame, utterance, stream, through);
          }
          this.event({ type: "nothing", utterance });
        }
        this.begun.delete(utterance);
        if (this.live.delete(utterance)) this.toPage({ type: "live", who: PERSON, text: "" });
        this.settle(stream, through);
        // All that was noticed has been recognised in time. Without this, the session would be told that
        // words are missing if speech says only a while later that it works again.
        if (this.begun.size === 0 && !this.isLong()) this.missing = undefined;
      }
    }
  }

  /** Something was said, but speech is not sure what. The page shows that, so that the user can say it again. */
  private unclear(frame: Frame, utterance: string, stream: Stream, through: number): void {
    const now = this.around.now();
    if (frame.why === "echo" || this.history.state.quiet) return;
    this.unclearAnswer(this.begun.get(utterance) ?? now);
    if (this.unclearAt !== undefined && now - this.unclearAt < UNCLEAR_MS) return;
    this.unclearAt = now;
    const number = this.history.number();
    this.store({
      id: `e-${number}`,
      at: this.begun.get(utterance) ?? now,
      ...(frame.end === undefined ? {} : { end: whole(frame, "end") }),
      who: { id: PERSON, name: stream.person, kind: "person" },
      kind: "words",
      text: "",
      unclear: true,
      _number: number,
      _stream: stream.id,
      _through: through,
    });
  }

  /**
   * Most of what speech is unsure about is noise, so the session hears of it only where it matters: right
   * after a question of its own. Asking again is a new question, so then not again until the user has
   * said or typed something, or in a noisy room it would never end.
   */
  private unclearAnswer(at: number): void {
    const last = this.history.sorted().findLast((entry) => !entry.unclear);
    if (last?.kind !== "reply" || !last.end) return;
    const newest = this.newestWords();
    if (newest === this.unclearAfter) return;
    const isQuestion = /\?["')\]*_\s]*$/.test(last.spoken ?? last.text);
    if (last.state !== "heard" || !isQuestion) return;
    if (this.around.now() - last.end > ANSWER_MS) return;
    if (this.tellMissing("unclear", at)) this.unclearAfter = newest;
  }

  private newestWords(): number {
    return Math.max(0, ...this.history.words().map((entry) => entry.seq ?? 0));
  }

  /** While recognition fails: once that something was said, and once if no words came of it in the end. */
  private lookForMissing(): void {
    const now = this.around.now();
    const { missing } = this;
    if (this.around.isHearingDown() && (missing || this.begun.size > 0)) {
      this.missing ??= {
        since: Math.min(...this.begun.values()),
        noticedAt: now,
        through: new Map(),
        told: false,
        words: false,
      };
      for (const { id, last } of this.around.sound.ofCall(this.id))
        this.missing.through.set(id, last);
      const isSoon =
        this.toldFailingAt !== undefined && now - this.toldFailingAt < FAILING_AGAIN_MS;
      if (this.isLong() && !this.missing.told && !isSoon) {
        this.missing.told = this.tellMissing("failing", this.missing.since);
        if (this.missing.told) this.toldFailingAt = now;
      }
      return;
    }
    if (!missing || this.around.isHearingDown()) return;
    const isOpen = [...missing.through].some(
      ([id, last]) => (this.around.sound.get(id)?.done ?? last) < last,
    );
    if (isOpen && this.isLong()) return;
    this.missing = undefined;
    if (missing.told && !missing.words) this.tellMissing("none", missing.since);
  }

  private isLong(): boolean {
    return !!this.missing && this.around.now() - this.missing.noticedAt >= MISSING_MS;
  }

  /** Only for information, so it has no number and is not kept. Returns whether somebody was there. */
  private tellMissing(why: "failing" | "none" | "unclear", at: number): boolean {
    const watch = watcherOf(this.session, "watch");
    if (!watch || !this.attached || this.history.state.quiet) return false;
    watch.send({ type: "words.missing", call: this.id, why, at });
    return true;
  }

  settle(stream: Stream, through: number): void {
    this.around.sound.settle(stream, through);
    if (stream.id === this.page?.stream)
      this.toPage({ type: "audio.done", stream: stream.id, through: stream.done });
    this.event({ type: "settled", stream: stream.id, through: stream.done });
  }

  private finalWords(
    frame: Frame,
    words: string,
    utterance: string,
    stream: Stream,
    through: number,
  ): void {
    const at = whole(frame, "at");
    const before = this.history.words().at(-1);
    const seq = this.history.number();
    const isLate = this.isLong() && stream.done < (this.missing?.through.get(stream.id) ?? -1);
    if (isLate && this.missing) this.missing.words = true;
    const cameLate = this.cameLate(whole(frame, "end"), stream);
    const entry: Entry = {
      id: `e-${seq}`,
      seq,
      at,
      end: whole(frame, "end"),
      who: { id: PERSON, name: stream.person, kind: "person" },
      kind: "words",
      text: words,
      _stream: stream.id,
      _through: through,
      ...(isLate || cameLate ? { _late: true } : {}),
    };
    this.mayOrder(entry, entry.end, stream);
    // Late words can be older than what was typed meanwhile.
    const continues =
      before !== undefined && at >= before.at && at - (before.end ?? before.at) <= CONTINUES_MS;
    // Both times are from the clock of the page, which can be wrong by any amount.
    const quietMs = Math.min(Math.max((stream.at ?? 0) - whole(frame, "end"), 0), PIECE_ENDS_MS);
    const atOnce = STOP.test(words);
    this.event({ type: "final", utterance, seq, atOnce, quietMs }, { entry, continues });
    // Not in a quiet night: a television says whole sentences, and noise is taken for short phrases.
    const { quiet, used } = this.history.state;
    if (quiet) return;
    if (used || isSpeech(words)) this.isUsed();
  }

  /**
   * Whether this was said before the page's last join and only came now, so that it can't be the answer to what
   * the session has said meanwhile. Not all words from a gap: on the road there are many, and the session would keep
   * asking back.
   */
  private cameLate(saidAt: number, stream: Stream | undefined): boolean {
    const { joined } = stream ?? {};
    if (!stream || !joined || saidAt >= joined.page) return false;
    return (
      joined.page - saidAt > LATE_MS || this.history.repliedSince(this.hubTime(saidAt, stream))
    );
  }

  /** The clock of the page can be wrong by any amount, so only its distance from the join counts. */
  private hubTime(at: number, { joined }: Stream): number {
    return joined ? joined.hub - (joined.page - at) : at;
  }

  speechHere(): void {
    this.event({ type: "speech-here" });
  }

  speechGone(): void {
    const open = this.around.sound.ofCall(this.id).find((s) => s.frames.length > 0);
    this.event({ type: "speech-gone", ...(open ? { stream: open.id, n: open.last } : {}) });
    if (this.live.size > 0) this.toPage({ type: "live", who: PERSON, text: "" });
    this.live.clear();
    this.begun.clear();
  }

  /** Whether the reply is one of this call. */
  isMaking(entry: unknown): boolean {
    return typeof entry === "string" && this.making.has(entry);
  }

  made(frame: Frame): void {
    const entry = name(frame, "entry");
    const making = this.making.get(entry);
    if (!making) return;
    if (frame.type === "say.failed") {
      this.around.log.write("say.failed", { call: this.id, entry });
      return this.event({ type: "make-failed", entry });
    }
    const n = whole(frame, "n");
    const pcm = optionalText(frame, "pcm");
    const last = frame.last === true;
    const play = { type: "play", entry, n, ...(pcm ? { pcm } : {}), ...(last ? { last } : {}) };
    making.frames.push(play);
    if (making.begun) this.toPage(play);
    const characters = typeof frame.chars === "number" ? frame.chars : undefined;
    this.event({
      type: "made",
      entry,
      ms: lengthOf(play),
      last,
      ...(characters === undefined ? {} : { characters }),
    });
  }

  // --- The rule and what it wants done ---

  private event(event: rule.Event, words?: { entry: Entry; continues: boolean }): void {
    const { state, effects } = rule.step(this.state, event, this.around.now());
    this.state = state;
    for (const effect of effects) this.carryOut(effect, words);
    if (state.refused !== (this.history.state.refused === true))
      this.history.setState({ refused: state.refused }, this.around.now());
    this.note();
    if (this.closing && !rule.isPlaying(this.state)) this.closed();
  }

  private carryOut(effect: rule.Effect, words?: { entry: Entry; continues: boolean }): void {
    switch (effect.do) {
      case "make": {
        const making = this.making.get(effect.entry);
        if (!making) return;
        making.frames = [];
        if (this.history.state.quiet) return;
        const { text: content, form } = making;
        this.around.toSpeech({
          type: "say.make",
          entry: effect.entry,
          text: content,
          form,
          voice: this.voice,
        });
        return;
      }
      case "drop":
        this.around.toSpeech({ type: "say.drop", entry: effect.entry });
        return;
      case "begin": {
        const making = this.making.get(effect.entry);
        if (!making) return;
        this.around.toSpeech({ type: "playing", entry: effect.entry, on: true });
        making.begun = true;
        for (const frame of making.frames) this.toPage(frame);
        return;
      }
      case "pause": {
        const making = this.making.get(effect.entry);
        if (making) making.begun = false;
        this.around.toSpeech({ type: "playing", entry: effect.entry, on: false });
        return;
      }
      case "resume": {
        const making = this.making.get(effect.entry);
        if (!making) return;
        this.around.log.write("reply.on", { call: this.id, entry: effect.entry, ms: effect.ms });
        // What it asks may stand at its end, and that is heard only now.
        const entry = this.history.get(effect.entry);
        if (entry) this.history.put({ ...entry, _begunAt: this.around.now() });
        this.around.toSpeech({ type: "playing", entry: effect.entry, on: true });
        making.begun = true;
        for (const frame of soundFrom(making.frames, effect.ms)) this.toPage(frame);
        return;
      }
      case "stop":
        this.toPage({ type: "play.stop", entry: effect.entry });
        return;
      case "level":
        // So that the log can say later whether a reply that was hard to hear was made quieter here.
        this.around.log.write("play.level", {
          call: this.id,
          entry: this.state.replies.find((r) => r.playing)?.entry,
          level: effect.level,
        });
        this.toPage({ type: "play.level", level: effect.level, ms: effect.ms });
        return;
      case "state":
        return this.replyState(effect);
      case "words":
        return this.tellWords(effect, words);
      case "hand-over":
        this.around.log.write("words.over", { call: this.id, ms: effect.ms });
        return this.deliver();
    }
  }

  private keepDoubts(entry: string, frame: Frame): void {
    const doubts = doubtsOf(frame);
    if (doubts.length > 0 && this.history.get(entry)?.state === "playing")
      this.doubts.set(entry, doubts);
  }

  private replyState({ entry: id, state, heard }: Extract<rule.Effect, { do: "state" }>): void {
    const entry = this.history.get(id);
    if (!entry) return;
    const now = this.around.now();
    // `at` stays the moment it was said. Otherwise a reply that waits would stand before the one that plays.
    const times = state === "playing" ? { _begunAt: now } : { end: entry.end ?? now };
    if (entry.state === "playing" && state !== "playing")
      this.around.toSpeech({ type: "playing", entry: id, on: false });
    const doubts = state === "heard" ? this.doubts.get(id) : undefined;
    const doubt = doubts ? { doubt: doubts } : {};
    if (state !== "playing") this.doubts.delete(id);
    this.store({ ...entry, ...times, state, ...(state === "playing" ? {} : { heard }), ...doubt });
    if (state !== "playing") {
      this.making.delete(id);
      this.restart.replyEnded(id, state, doubts !== undefined);
    }
    this.toTools({ type: "reply.state", entry: id, state, heard, ...doubt });
  }

  private tellWords(
    effect: Extract<rule.Effect, { do: "words" }>,
    words?: { entry: Entry; continues: boolean },
  ): void {
    if (effect.utterance !== undefined && words) {
      this.store(words.entry);
      this.queueWords(words.entry, words.continues, effect, effect.unheard);
    } else {
      const now = this.around.now();
      const seq = this.history.number();
      const who = { id: PERSON, name: this.page?.name ?? "Guest", kind: "person" };
      this.queueWords(
        { id: `e-${seq}`, seq, at: now, end: now, who, kind: "words", text: "" },
        false,
        {},
        effect.unheard,
      );
    }
    this.history.told(effect.unheard);
    this.deliver();
  }

  /** Puts the words where they stay until the session has confirmed them. */
  private queueWords(
    entry: Entry,
    continues: boolean,
    { over, goesOn }: { over?: string; goesOn?: true },
    unheard: rule.Unheard[],
  ): void {
    const fits: rule.Unheard[] = [];
    const rest = [...unheard];
    const echo = this.history.takeEchoes();
    // Only with real words, so that a noise never reaches the session by itself.
    const perhaps = entry.text ? this.history.takePerhaps(this.around.now()) : [];
    // Only with real words, so that a doubt never wakes the session.
    const doubts = entry.text ? this.history.doubts() : [];
    const doubt = doubts.slice(-MOST_DOUBTS);
    let bytes = size(entry.text) + size(echo) + size(perhaps);
    while (rest[0] && (bytes += size(rest[0])) < MAX_CONTENT)
      fits.push(rest.shift() as rule.Unheard);
    this.history.outbox.add(String(entry.seq), this.around.now(), {
      type: "words",
      call: this.id,
      seq: entry.seq,
      entry: entry.id,
      at: entry.at,
      end: entry.end,
      who: this.personWho(entry.who.name),
      text: entry.text,
      continues,
      ...(entry.typed ? { typed: true } : {}),
      ...(entry._late ? { late: true } : {}),
      ...(over ? { over } : {}),
      ...(goesOn ? { goesOn } : {}),
      ...(echo.length > 0 ? { echo } : {}),
      ...(perhaps.length > 0 ? { perhaps } : {}),
      ...(doubt.length > 0 ? { doubt } : {}),
      unheard: fits,
    });
    this.around.log.write("words", {
      call: this.id,
      seq: entry.seq,
      size: entry.text.length,
      unheard: fits.length,
      doubt: doubt.length || undefined,
    });
    this.history.told(doubts);
    if (rest.length === 0) return;
    const seq = this.history.number();
    this.queueWords({ ...entry, id: `e-${seq}`, seq, text: "" }, false, {}, rest);
  }

  /** Hands over what the session has not confirmed yet, once it has opened the call and the user has finished. */
  deliver(): void {
    const watch = watcherOf(this.session, "watch");
    if (watch && this.attached) this.handOver(watch);
    this.restart.tell();
  }

  private handOver(watch: Connection): void {
    const frames: Frame[] = [];
    const from = this.keptFrom();
    const send = (frame: Frame) => void frames.push(frame);
    try {
      this.history.outbox.deliver(watch, send, undefined, ({ key }) => Number(key) >= from);
    } finally {
      // Also if the disk is full in the middle: those before it count as sent already.
      // `more` is never stored, since which words are the last can be different when they are sent again.
      for (const [i, frame] of frames.entries()) {
        const isMore = frame.type === "words" && frames[i + 1]?.type === "words";
        watch.send(isMore ? { ...frame, more: true } : frame);
      }
      this.sayTaken(frames);
    }
  }

  /** What the user said is with the session now, for the page's sound. Once for a whole message, and not again. */
  private sayTaken(frames: Frame[]): void {
    // In a quiet night what is heard may be a television, and the user is asleep.
    const { quiet } = this.history.state;
    const counts = (f: Frame) => f.text !== "" && !f.repeated && (f.typed === true || !quiet);
    const words = frames.filter((f) => f.type === "words" && counts(f));
    const last = words.at(-1);
    if (last) this.toPage({ type: "words.taken", call: this.id, through: last.seq });
  }

  private store(entry: Entry): void {
    this.history.put(entry);
    this.toPage({ type: "entry", entry: open(entry) });
  }

  // --- Telling everybody ---

  /** Sends the state of the call to the page if something in it has changed. */
  show(always = false): void {
    const people: Frame[] = [];
    if (this.page)
      people.push({ id: PERSON, name: this.page.name, kind: "person", mic: this.page.mic });
    if (this.sessionIs() !== "nobody") {
      const { state, model, effort, context } = this.session ?? {};
      people.push({
        ...this.sessionWho(),
        ...(state ? { state } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...this.versions.session,
        ...(context ? { context } : {}),
      });
    }
    const frame = {
      type: "call.state",
      call: this.id,
      people,
      session: this.sessionIs(),
      hub: this.around.version,
      ...(this.restart.hasFailed() ? { failed: true } : {}),
      speech: this.around.speech(),
      ...(this.around.speechText() ? { speechText: this.around.speechText() } : {}),
      ...this.around.speechWith(),
    };
    const shown = JSON.stringify(frame);
    if (shown === this.shown && !always) return;
    this.shown = shown;
    this.toPage(frame);
  }

  showTasks(): void {
    // After a restart the page can be back before its session. An empty list would wipe what it shows.
    const { tasks, leftOut } = this.session ?? {};
    if (tasks) this.toPage({ type: "tasks", tasks, ...(leftOut ? { leftOut } : {}) });
  }

  private sessionIs(): "here" | "restarting" | "nobody" {
    if (this.attached || this.closing) return "here";
    // After a restart of the hub this holds for the session that is stored with the call.
    if (this.history.state.session && this.around.now() - this.leftAt < this.around.listenMs)
      return "restarting";
    return "nobody";
  }

  private nobodySince(): number {
    return this.history.state.session
      ? this.leftAt + this.around.listenMs
      : this.history.state.nobodySince;
  }

  private sayWhoIsHere(): void {
    this.toSession({
      type: "user.here",
      call: this.id,
      here: this.page !== undefined,
      back: this.page?.back ?? false,
      at: this.around.now(),
    });
  }

  private sayMic(): void {
    if (this.page)
      this.toSession({
        type: "user.mic",
        call: this.id,
        mic: this.page.mic,
        at: this.around.now(),
      });
  }

  private sessionWho(): Entry["who"] {
    const { session } = this;
    if (!session)
      return this.history.state.session ?? { id: "s-0", name: "session", kind: "agent" };
    return {
      id: session.address,
      name: this.sessionName ?? this.around.sessions.nameOf(session),
      kind: "agent",
    };
  }

  private personWho(personName: string): Frame {
    // Until guests exist, everybody who has the code counts as the user.
    return { id: PERSON, name: personName, kind: "person", trust: "code" };
  }

  private toPage(frame: Frame): void {
    // The rule never lets this happen. It is looked at again here, because somebody may be asleep.
    if (this.history.state.quiet && (frame.type === "play" || frame.type === "play.level")) return;
    if (this.page) this.around.toPage(this.page.id, this.id, frame);
  }

  private toTools(frame: Frame): void {
    if (this.attached) for (const tools of this.session?.tools ?? []) tools.send(frame);
  }

  private toSession(frame: Frame): void {
    this.toTools(frame);
    if (this.attached) watcherOf(this.session, "watch")?.send(frame);
  }

  // --- Time ---

  tick(): void {
    if (this.attached || this.page) this.usedAt = this.around.now();
    if (this.history.state.session && this.sessionIs() === "nobody")
      this.history.setSession(undefined, this.around.now(), this.nobodySince());
    this.event({ type: "tick" });
    this.tellQuiet();
    this.lookForMissing();
    this.quietAgain();
    this.withoutSpeech();
    this.restart.tick();
    this.show();
  }

  expire(): void {
    this.history.expire(this.around.now() - KEEP_WAITING_MS);
    this.note();
  }
}

export const whoIs = ({ address, pid }: Session): Who => ({ address, pid });

/** How many tasks a session has left out of its list, if any. */
export function leftOutOf(frame: Frame): number | undefined {
  const count = frame.leftOut === undefined ? 0 : whole(frame, "leftOut");
  return count > 0 ? count : undefined;
}

/** Checks a task list from a session. */
export function tasksOf(frame: Frame): Frame[] {
  const tasks = list(frame, "tasks", 500);
  for (const task of tasks) {
    name(task, "id");
    text(task, "title");
    if ((optionalText(task, "text") ?? "").length > 20_000)
      throw new Refusal("too-large", "The text of a task may have 20,000 characters at most.");
    if (!TASK_STATES.includes(text(task, "state")))
      throw new Refusal("bad-frame", `The state of a task is one of: ${TASK_STATES.join(", ")}.`);
    // One task that the page can't show would cost the user the whole list.
    const { blockedBy } = task;
    if (
      blockedBy !== undefined &&
      !(Array.isArray(blockedBy) && blockedBy.every((id) => typeof id === "string"))
    )
      throw new Refusal("bad-frame", '"blockedBy" is a list of task ids.');
    for (const need of task.needs === undefined ? [] : list(task, "needs", 100)) {
      name(need, "id");
      text(need, "text");
      text(need, "kind");
      optionalText(need, "yes");
      optionalText(need, "no");
    }
  }
  if (size(tasks) > MAX_FRAME - 1024)
    throw new Refusal("too-large", "The task list may have 1 MiB at most.");
  return tasks;
}
