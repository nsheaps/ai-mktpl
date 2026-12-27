// One call: joins, comes back after a lost connection, and keeps what is known about it.
// It knows nothing about how the page looks.

import { CallError, unsure } from "./call-error.ts";
import { isPhone } from "./devices.ts";
import { lookUp } from "./dom.ts";
import type { Doubt } from "./doubt.ts";
import { FailedJoins, type Reason } from "./failed-joins.ts";
import { LastReply } from "./last-reply.ts";
import {
  randomId,
  toBase64,
  type CallState,
  type Entry,
  type Frame,
  type Link,
  type LinkState,
  type Task,
} from "./frames.ts";
import { callState, named, wholeTask } from "./from-hub.ts";
import { PROBLEM, SESSION } from "./notices.ts";
import { Sound } from "./sound.ts";
import {
  dropTranscript,
  loadTranscript,
  loadUnheard,
  loadUnsent,
  MOST_TRANSCRIPT,
  saveTranscript,
  saveUnheard,
  saveUnsent,
  type Unsent,
} from "./storage.ts";
import { Signals, stateOf } from "./signals.ts";
import { type Tone, Tones } from "./tones.ts";
import { Transcript } from "./transcript.ts";
import { UnsentSound, Voice } from "./unsent-sound.ts";
import { VERSION } from "./version.ts";

const LOUD = 0.01;
/** So long the page listens without a hub or a connection, and no longer. */
const DEAF_MS = 60_000;
/** The link says `quiet` so long after the last sign of the Mac. */
const QUIET_AFTER_MS = 3_000;
/** So long an open microphone may give nothing at all, not even noise, before the page says so. */
const DEAD_MS = 30_000;
/** So long one that was just opened may, before the page says what may be wrong. It goes on waiting. */
const SLOW_MS = 5_000;
/** So much longer the microphone stays on after letting go, so that the last word is whole. */
const TAIL_MS = 200;
/** So often the page asks again when no session has the call. */
const NO_CALL_MS = 5_000;
/** So often it asks again while another page has the place. */
const TAKEN_MS = 5_000;
/** A press on "Join here instead" or "Come back here" counts so long. Later the user may have joined
 *  elsewhere, and this page would throw them out and open its microphone. */
const PRESS_MS = 20_000;
/** Longer after the press the user may be somewhere else. Then the page goes in muted if it waited for
 *  the place, or if it is out of sight. */
const WAITED_MS = 60_000;
/** So long the page looks for the Mac before that counts as a failed try. */
const SEARCH_FAILS_MS = 18_000;
/** So long after the first request it asks to join once more when no answer comes over a connection
 *  that is there. Then twice as long each time: a very slow line should not get more to carry. */
const JOIN_AGAIN_MS = 8_000;
const JOIN_AGAIN_MOST_MS = 32_000;
/** So long the sound has to be off before replies that wait are shown to be read. */
const SILENT_MS = 1_000;

/** What the hub's answer to a join means for the list of failed ones. */
const REASON: Record<string, Reason> = { busy: "taken", "no-call": "no-session" };

/** Why there is no connection, as the link names it. */
export const NO_WAY = "no-direct-connection";
export const NO_MEETING_POINT = "no-meeting-point";

/** So long without loud sound before the page reloads by itself while speech isn't running. */
const STILL_MS = 120_000;
/** So long the hub may take to say that it has everything. */
const ANSWER_MS = 3_000;

export type Phase = "out" | LinkState | "joining" | "in";
export type Mic = "open" | "muted" | "push";
export type Change = "call" | "transcript" | "live" | "tasks" | "sound" | "mic";

export type JoinValues = {
  code: string;
  name: string;
  muted: boolean;
  push: boolean;
  chat: boolean;
  /** The page came back by itself. */
  back: boolean;
  /** Before the page was reloaded, it was quiet. */
  quiet?: boolean;
  /** Takes the place of the page in the call. */
  instead?: boolean;
  /** Reloaded before it was in the call: nobody has pressed for this join. When somebody last did. */
  first?: number;
  /** That press had not reached the hub yet. */
  asks?: boolean;
};

/** Sent as the name if the user gave none. The hub never takes two of these for the same person. */
export const NO_NAME = "User";

/** An answer to a task or typed text. It is sent again until the hub has confirmed it, with the
    same id. */
/** The answer to a point of a task, or a message about it. */
export type Comment = { task: string; need?: string; answer?: string; text?: string };

/** Another page has the place in the call. */
export type Taken = {
  /** The name typed there. Empty: the hub doesn't say it. */
  who: string;
  /** The hub lets this page take the place. */
  mayTake: boolean;
};

type Pending = { resolve(frame: Frame): void; reject(error: Error): void };

export class Call {
  phase: Phase = "out";
  /** What went wrong at the last try, in words for the user. */
  problem = "";
  /** The page waits for the place and goes in by itself. Until then neither microphone nor sound
   *  runs. */
  taken?: Taken;
  /** It was in the call and another page has its place, or the session has put it out. It comes back
   *  only by a press: else its microphone could open in an empty room once the other page leaves. */
  isOut = false;
  /** What the Mac said when it refused the connection. */
  refusal = "";
  readonly failed = new FailedJoins();
  private searching?: ReturnType<typeof setTimeout>;
  /** The session's name for the sentences about it, also while it's away. */
  sessionName = SESSION;
  /** A session has been in this call since the page is in it. */
  sessionWasHere = false;
  phaseSince = 0;
  /** Since when it looks for the Mac without having reached it, over all tries. */
  tryingSince = 0;
  /** When the user last pressed for joining. */
  pressedAt = 0;
  /** It has muted itself, because it goes in so long after the press or out of sight. */
  mutedByWait = false;
  /** Why there is no connection, by the link's code. */
  reason = "";
  /** What the hub knows beyond the first version. */
  private can: unknown[] = [];
  /** A reply is heard for the first time, or for the last. For the debug window and the hub's log. */
  onReply: (what: "begin" | "end", doubts: Doubt[]) => void = () => {};
  private begun?: string;
  private lastReply = new LastReply();
  /** For the debug view. */
  readonly numbers = { joins: 0, lastWords: 0, toReply: 0, micOpening: 0 };
  me = "";
  id = "";
  state?: CallState;
  tasks: Task[] = [];
  /** Rows of the list that are broken. The page says how many. */
  tasksLeftOut = 0;
  /** So many of the oldest finished tasks the Mac didn't send. */
  tasksOlder = 0;
  /** Whether the session's list has come; an empty one before that says nothing. */
  tasksKnown = false;
  live = new Map<string, string>();
  muted = false;
  /** The user's choice. */
  private pushes = false;
  /** In the call without its sound: replies are only text, and the microphone exists only while the
   *  button is held. */
  chat = false;
  held = false;
  /** Real sound has come since the microphone was last let through. */
  micRuns = false;
  private openedAt = 0;
  /** It was really closed before, so it takes a moment. */
  private reopens = false;
  /** The button was let go before the microphone had opened, perhaps by the
   *  browser's question whether it may. */
  tooSoonAt = 0;
  private tail?: ReturnType<typeof setTimeout>;
  /** Nothing has come over the connection for a moment. */
  quiet = false;
  /** Nothing is played, whatever comes, until the user has pressed something. */
  hushed = false;
  /** Words came while it was so: the user may be waiting for an answer they can't hear. */
  spokeHushed = false;
  private saidHere = false;
  /** When the user finished the words that have no spoken reply yet. */
  private waitsForReply = 0;
  /** The hub has died; the link is still there and will say when there is a new one. */
  hubGone = false;
  /** Since when the page knows of a restart that isn't over, of the session or the hub. */
  restartSince = 0;
  /** The microphone lets sound through, and it is sent or kept. */
  listening = false;
  micLevel = 0;
  /** When the microphone last gave something that may be words. */
  loudAt = 0;
  replyLevel = 0;
  /** When somebody last said something, for a quiet moment to reload in. */
  lastSpeech = 0;
  readonly transcript = new Transcript();
  readonly sound: Sound;
  /** From an earlier call, for the next time it is joined. */
  readonly unsent = new UnsentSound(() => this.tell("call"));
  private voice = new Voice();

  private name = "";
  private code = "";
  private back = false;
  private instead = false;
  private reloaded = false;
  /** The hub hasn't answered the user's last press yet. Until then each request is one of the user, even
   *  if the press takes no place any more: a hub that has put this page out lets it in only by one. */
  asks = false;
  /** Neither microphone nor sound runs, because the page only waits. */
  private silent = false;
  private pressEnds?: ReturnType<typeof setTimeout>;
  private pending = new Map<string, Pending>();
  private unconfirmed = new Map<string, Unsent>();
  /** Those of them that have never gone out. */
  private kept = new Set<string>();
  /** Typed text was confirmed, or could not be sent. */
  onTyped: (text: string, result: Frame | Error) => void = () => {};
  onComment: (comment: Comment, result: Frame | Error) => void = () => {};
  private listeners: ((change: Change) => void)[] = [];
  /** The hub has said, since the last join, who is there. */
  private known = false;
  /** Sound goes out as it comes. If not, it waits in the outbox. */
  private flowing = false;
  /** The hub is there, but no session has the call, so it lets nobody in yet. */
  noCall = false;
  private retry?: ReturnType<typeof setTimeout>;
  /** Hub or connection have been away for too long, so nothing is recorded any more. */
  deaf = false;
  private awayTimer?: ReturnType<typeof setTimeout>;
  private awaySince = 0;
  /** The last sign of the Mac, while nothing comes. */
  private quietSince = 0;
  /** When the microphone last gave anything but zeros. */
  private heardAt = 0;
  private sentMic = "";
  private wantsMic = "";
  private saving?: ReturnType<typeof setTimeout>;
  private unheardTimer?: ReturnType<typeof setTimeout>;
  private round = 0;
  /** Whether the older messages are being asked for since this join. */
  private walked = false;
  /** Not while it is quiet: the user may be asleep. */
  private signals = new Signals((signal) => this.signal(signal));
  private tones = new Tones((tone) => {
    if (this.hasTones) this.sound.tone(tone);
  });
  /** The user's choice in the settings. */
  sounds = true;

  constructor(
    private link: Link,
    private showCode: (code: string) => void,
  ) {
    this.sound = new Sound({
      frame: (samples, level) => this.fromMicrophone(samples, level),
      closed: () => this.sendMic(),
      played: (entry, ms, end, doubts, stopped) => {
        this.lastReply.report({ entry, ms, end, doubts, stopped });
        if (this.phase === "in") {
          const over = end && !this.sound.leaving; // Else `page.leave` cuts it where it is.
          const doubt = over && doubts.length > 0 && this.can.includes("played.doubt");
          this.send({
            type: "played",
            entry,
            ms,
            ...(over ? { end: true } : {}),
            ...(doubt ? { doubt: doubts } : {}),
          });
        }
        this.lastSpeech = Date.now();
        // One that was stopped before its first sound neither begins nor ends.
        if (ms > 0 && entry !== this.begun) {
          this.begun = entry;
          this.onReply("begin", []);
        }
        if (end && entry === this.begun) {
          this.begun = undefined;
          this.onReply("end", doubts);
        }
      },
      replyLevel: (level) => {
        this.replyLevel = level;
        this.tell("sound");
      },
      changed: () => {
        this.heardAt = Date.now();
        if (this.sound.microphone !== "on") this.micRuns = false;
        this.showWaiting();
        this.tell("call");
      },
    });
    this.onChange(() => this.lookSignals());
    link.on("state", (state, info) => this.fromLink(state, info));
    link.on("frame", (frame) => this.fromHub(frame as Frame));
  }

  private signal(signal: Parameters<Sound["signal"]>[0]): void {
    if (this.hasTones) this.sound.signal(signal);
  }

  get hasTones(): boolean {
    return this.sounds && !this.hushed && !this.chat;
  }

  private lookSignals(): void {
    const known = this.phase === "in" && this.known && !this.hubGone && !this.quiet;
    const here = known && this.state?.session === "here"; // Else nobody knows what it does.
    const talking = this.held || this.live.has(this.me);
    this.sound.talking = talking;
    this.signals.look({
      state: here ? stateOf(this.state!.people) : undefined,
      replying: this.sound.isPlaying,
      talking,
    });
  }

  onChange(listener: (change: Change) => void): void {
    this.listeners.push(listener);
  }

  private tell(change: Change): void {
    for (const listener of this.listeners) listener(change);
  }

  /** The microphone needs the button. */
  get push(): boolean {
    return this.chat || this.pushes;
  }

  /** The user talks or wants to, and the microphone will give sound in a moment. */
  get opening(): boolean {
    const comes = ["off", "asking", "on"].includes(this.sound.microphone);
    const gives = this.micRuns && !this.sound.isRestarting;
    return this.reopens && !gives && comes && !this.nobody && !this.micDead;
  }

  get mic(): Mic {
    // With push to talk nothing is heard without a press anyway.
    if (this.push) return this.held ? "open" : "push";
    return this.muted ? "muted" : "open";
  }

  /** No session has the call: then nothing listens. */
  get nobody(): boolean {
    return this.deaf || this.noCall || !!this.taken || this.state?.session === "nobody";
  }

  /** Sound that the hub has not settled yet. */
  get outbox(): Voice["outbox"] {
    return this.voice.outbox;
  }

  /** The page is still on its way to the meeting point, where it finds the Mac. */
  get isMeeting(): boolean {
    return ["preparing", "meeting"].includes(this.link.joining?.().stage ?? "");
  }

  /** The browser doesn't let the page reach devices in the own network, such as the Mac. */
  get networkIsBlocked(): boolean {
    return this.link.joining?.().localNetwork === "denied";
  }

  /** Since the join, or before the reload the page came back from. */
  get hasBeenIn(): boolean {
    return this.back;
  }

  get inCall(): boolean {
    return this.phase !== "out";
  }

  // Coming and going

  join(values: JoinValues): void {
    if (this.inCall) return;
    this.name = values.name;
    this.code = values.code;
    this.voice = this.unsent.byCode(values.code, values.name) ?? this.voice;
    this.muted = values.muted && !values.push; // Nothing is heard without a press then.
    this.pushes = values.push;
    this.chat = values.chat;
    this.sound.setChat(values.chat);
    this.held = false;
    this.back = values.back;
    this.instead = values.instead === true;
    this.reloaded = values.first !== undefined;
    this.asks = values.asks ?? (!values.back && !this.reloaded);
    this.pressed(values.first);
    this.isOut = false;
    this.sessionName = SESSION;
    this.sessionWasHere = false;
    this.hushed = values.quiet === true; // Until the hub says how it is now.
    this.tones.begin(values.back);
    this.problem = "";
    const kept = values.back ? loadTranscript() : undefined;
    if (kept) {
      this.id = kept.call;
      for (const id of loadUnheard(kept.call)) this.transcript.unheard.add(id);
      this.transcript.add(kept.entries, { old: true });
    } else this.forget();
    this.takeUnsent(values.back);
    this.reason = "";
    this.setPhase("searching");
    if (values.back) this.away();
    this.showCode(values.code);
    this.startSound();
    this.link.connect(values.code).catch((error) => {
      this.endSound();
      this.finish((error as Error).message);
    });
    this.tell("transcript");
  }

  private startSound(): void {
    this.silent = false;
    void this.sound.start().catch(() => {
      this.problem = "The sound of this page could not be started. Reload the page.";
      this.tell("call");
    });
  }

  /** The page keeps asking. */
  private waitForPlace({ who, same }: CallError): void {
    this.noCall = false;
    this.onlyWait({ who, mayTake: same });
    this.retry = setTimeout(() => void this.enter(), TAKEN_MS);
  }

  private onlyWait(taken: Taken): void {
    this.beSilent();
    this.instead = false; // One press is for one try.
    this.taken = taken;
    this.changeMic();
    this.tell("call");
  }

  private beSilent(): void {
    if (!this.silent) this.endSound();
    this.silent = true;
  }

  /** Nobody has pressed for the next request: it goes in only if the place is free. */
  private get waits(): boolean {
    return (!!this.taken || this.reloaded) && !this.asks;
  }

  private pressed(at = Date.now()): void {
    this.pressedAt = at;
    this.mutedByWait = false;
    clearTimeout(this.pressEnds);
    if (this.instead) this.pressEnds = setTimeout(() => this.endPress(), PRESS_MS);
  }

  /** The press hasn't led into the call in time. It takes no place any more, but still asks to come in. */
  private endPress(): void {
    if (!this.instead) return;
    this.onlyWait({ who: "", mayTake: true });
    // A request that is under way has the press in it and would be repeated.
    if (this.phase === "joining") void this.enter();
  }

  /** It has waited for long: whoever pressed may be somewhere else. */
  private muteAfterWait(): void {
    if (this.muted || this.push || this.chat) return;
    this.muted = this.mutedByWait = true;
  }

  /** Call this in a press: with it the browser lets the sound start. */
  takeOver(): void {
    if (!this.taken) return;
    this.taken = undefined;
    this.reloaded = false;
    this.instead = this.asks = true;
    if (this.mutedByWait) this.muted = false;
    this.pressed();
    this.phaseSince = Date.now(); // The sentences count from the press.
    this.startSound();
    if (this.phase === "joining") void this.enter();
    else this.tell("call");
  }

  async hangUp(): Promise<void> {
    if (!this.inCall) return;
    this.endSound("leaves");
    if (this.phase === "in") this.send({ type: "page.leave" });
    this.showCode("");
    this.finish("");
    this.forget(); // Who hangs up sees the form and nothing else. The next join brings it back.
    dropTranscript();
    this.tell("call");
    this.tell("transcript");
    await this.link.close();
  }

  /** Said without a connection, it waits for the same call, however this one ends: by "Hang up", or
   *  because another page has the place now; then also what was on its way at that moment. A hub that can't mark it as late could
   *  take an old "yes" for the answer to a new question; then it is deleted, as with a connection. */
  private keepUnsent(replaced: boolean): void {
    const { voice, id: call, code, name } = this;
    const cut = replaced || this.phase !== "in" || this.quiet || this.hubGone;
    const isKept = this.unsent.has(voice); // This join has not come so far as to take it.
    if (cut && call && voice.outbox.anyLoud && this.knows("late") && !isKept) {
      this.unsent.keep({ voice, call, code, name });
    }
  }

  /** The last thing before a reload. When it is done, the hub has been told. */
  async leaveForReload(): Promise<void> {
    this.tones.end();
    this.sound.stop();
    if (this.phase === "in") {
      // An utterance that is still open ends here.
      const on = this.sentMic === "open" || this.sentMic === "held";
      if (on) this.send({ type: "mic", open: false, why: "reload" });
      this.send({ type: "page.leave", reload: true });
    }
    this.save();
    await this.link.close();
  }

  /** Only somebody who was in the call hears that it is over. */
  private endSound(tone: Tone = "ended"): void {
    void this.sound.end(this.back && this.hasTones ? tone : undefined);
  }

  private finish(problem: string, replaced = false): void {
    this.keepUnsent(replaced);
    this.round++; // A join that is under way has no say any more.
    this.taken = undefined;
    this.instead = this.mutedByWait = false;
    clearTimeout(this.pressEnds);
    this.quietSince = 0;
    this.lastReply.forget();
    this.signals.end();
    this.failPending();
    const unconfirmed = [...this.unconfirmed.values()];
    this.unconfirmed.clear();
    for (const frame of unconfirmed) {
      const { id } = frame;
      this.delivered(frame, this.kept.has(id) ? new Error("The call ended before.") : unsure());
    }
    this.kept.clear();
    this.changedUnconfirmed();
    this.voice = new Voice();
    if (this.id) saveUnheard(this.id, this.transcript.unheard); // The next call may be the same one.
    // Unless the user has hung up, what was said stays until the next call or until the page is closed.
    clearTimeout(this.saving);
    this.saving = undefined;
    this.id = "";
    this.transcript.ended();
    this.live.clear();
    this.tasks = [];
    this.tasksLeftOut = this.tasksOlder = 0;
    this.tasksKnown = false;
    this.state = undefined;
    this.restartSince = 0;
    this.hushed = this.listening = this.hubGone = this.noCall = false;
    this.notAway();
    this.tones.end();
    clearTimeout(this.retry);
    clearTimeout(this.tail);
    this.held = false;
    this.sentMic = "";
    this.problem = problem;
    this.setPhase("out");
    this.tell("transcript");
    this.tell("live");
    this.tell("tasks");
  }

  private forget(): void {
    clearTimeout(this.saving);
    this.saving = undefined;
    this.transcript.clear();
    this.id = "";
  }

  private setPhase(phase: Phase): void {
    if (phase !== this.phase) {
      this.phaseSince = Date.now();
      clearTimeout(this.searching);
      if (phase === "searching")
        this.searching = setTimeout(() => {
          if (this.reason !== NO_MEETING_POINT) this.fails("looking", "nobody-answered");
        }, SEARCH_FAILS_MS);
    }
    if (["out", "joining", "in"].includes(phase)) this.tryingSince = 0;
    else this.tryingSince ||= Date.now();
    this.phase = phase;
    this.tell("call");
    this.tell("mic");
  }

  private fromLink(state: LinkState, info?: { code?: string; text?: string }): void {
    if (!this.inCall) return;
    this.takeReason(state, info?.code);
    const wasQuiet = this.quiet;
    this.quiet = state === "quiet";
    this.sound.pause(this.quiet || this.hubGone);
    if (state === "quiet") {
      this.quietSince ||= Date.now() - QUIET_AFTER_MS;
      this.tones.broken(); // Nothing has come for 3 seconds. A second connection may be there soon.
      return this.tell("call");
    }
    if (state === "connected") {
      this.quietSince = 0;
      if (!wasQuiet) return void this.enter();
      if (this.known && this.state && !this.hubGone) this.tones.session(this.state.session);
      return this.tell("call"); // The same connection goes on.
    }
    if (state === "refused" && info?.code === "replaced") {
      void this.link.close();
      this.endSound();
      this.isOut = true;
      return this.finish(info.text || PROBLEM.elsewhere);
    }
    // For any other reason the link tries again by itself.
    this.refusal = state === "refused" ? (info?.text ?? "") : "";
    if (state === "refused") {
      const { code } = info ?? {};
      const known = code === "version" || code === "clock";
      this.fails("connecting", known ? `refused-${code}` : "refused");
    } else if (state === "failed") this.fails("connecting", "no-direct-way");
    else if (info?.code === NO_MEETING_POINT) this.fails("meeting", "no-meeting-point");
    this.noCall = false;
    this.tones.broken();
    this.interrupted();
    this.setPhase(state);
    if (this.back) this.away();
  }

  private fails(...what: Parameters<FailedJoins["add"]>): void {
    this.failed.add(...what);
  }

  /** That there is no direct way stays known while the link tries again. */
  private takeReason(state: LinkState, code?: string): void {
    const before = this.reason;
    if (state === "failed") this.reason = NO_WAY;
    else if (state === "searching" && code) this.reason = code;
    else if (this.reason !== NO_WAY || !["searching", "connecting"].includes(state)) {
      this.reason = "";
    }
    // Only from now on can somebody answer.
    if (before === NO_MEETING_POINT && this.reason !== before) this.phaseSince = Date.now();
  }

  /** From here on the sound is only kept. After a minute the page stops recording. It counts
   *  from the last sign of the Mac. */
  private away(): void {
    if (this.deaf || this.awaySince) return;
    this.awaySince = this.quietSince || Date.now();
    const left = this.awaySince + DEAF_MS - Date.now();
    this.awayTimer = setTimeout(() => this.goDeaf(), left);
  }

  private goDeaf(): void {
    if (this.deaf) return;
    this.deaf = true;
    this.changeMic();
    this.tell("call");
  }

  private notAway(): void {
    clearTimeout(this.awayTimer);
    this.awaySince = 0;
    this.deaf = false;
  }

  /** The connection or the hub is gone: a reply counts as cut from here. */
  private interrupted(): void {
    this.lastReply.lose(this.sound.current);
    this.round++;
    this.known = this.flowing = this.hubGone = false;
    clearTimeout(this.retry);
    this.failPending();
    this.sound.stop();
    this.sound.pause(false);
    this.live.clear();
    this.tell("live");
  }

  /** The page is in front again. Meanwhile the phone may have stopped the sound or the network, and
   *  no timer has run. The link looks for a sign of life when the browser says that it is online. */
  inFront(): void {
    if (!this.inCall) return;
    this.sound.inFront();
    dispatchEvent(new Event("online"));
    if (this.waits && this.phase === "joining") void this.enter(); // It hasn't asked meanwhile.
  }

  private async enter(): Promise<void> {
    this.interrupted();
    this.sound.wake();
    const round = this.round;
    this.setPhase("joining");
    // The timer may have slept with the phone.
    if (this.instead && Date.now() - this.pressedAt >= PRESS_MS) {
      this.onlyWait({ who: "", mayTake: true });
    }
    const { waits } = this;
    if (waits && document.hidden) return this.beSilent(); // `inFront` asks again.
    // It may be in sight again. Once it has been in, only the user unmutes.
    if (this.mutedByWait && !this.back) this.muted = this.mutedByWait = false;
    const isLate = () => !this.back && Date.now() - this.pressedAt >= WAITED_MS;
    if (isLate() && (waits || document.hidden)) this.muteAfterWait();
    const { tries } = this.failed;
    const muted = this.mic === "muted"; // It may change before the answer is there. Not held isn't muted.
    try {
      const ok = await this.askToJoin({
        type: "page.join",
        name: this.name,
        muted,
        stream: this.voice.stream,
        version: VERSION,
        back: this.back,
        heard: this.lastReply.heard,
        ...(this.outbox.waiting().length > 0 ? { kept: this.outbox.last } : {}),
        ...(this.instead ? { instead: true } : {}),
        // The hub gives it no place that somebody has only lost for a moment.
        ...(waits ? { waits: true } : {}),
        ...(tries.length > 0 ? { tries } : {}),
      });
      if (round !== this.round) return;
      const call = String(ok.call ?? "");
      if (this.changeVoice(call)) return void this.enter();
      this.known = this.flowing = false; // What came until now belongs to a join before this one.
      this.walked = false;
      this.lastReply.forget();
      this.failed.sent(tries);
      this.reloaded = this.asks = false;
      this.instead = false; // Only this once: later the user may have gone elsewhere again.
      clearTimeout(this.pressEnds);
      if ((waits || isLate()) && document.hidden) this.muteAfterWait(); // The answer took its time.
      this.back = true;
      this.can = Array.isArray(ok.can) ? ok.can : [];
      if (this.chat && !this.canChat) {
        this.send({ type: "page.leave" });
        this.endSound();
        this.finish(PROBLEM.noChat);
        return void this.link.close();
      }
      this.noCall = false;
      this.hush(ok.quiet === true);
      this.me = String(ok.person ?? "");
      if (typeof ok.done === "number") this.outbox.settle(ok.done);
      if (this.id !== call) {
        this.transcript.clear();
        this.tell("transcript");
      }
      this.id = call;
      for (const id of loadUnheard(call)) this.transcript.unheard.add(id);
      this.unsent.take(this.voice); // Not sooner: a join that ends here must not cost anything.
      this.taken = undefined;
      if (this.silent) this.startSound();
      this.setPhase("in");
      this.numbers.joins++;
      this.sentMic = muted ? "muted" : "open";
      for (const frame of this.unconfirmed.values()) this.send(frame);
      this.kept.clear();
    } catch (error) {
      if (round !== this.round) return;
      const code = error instanceof CallError ? error.code : "";
      if (code === "busy") this.asks = false;
      const isPutOut = code === "busy" && (error as CallError).why === "put-out";
      this.fails("asking", isPutOut ? "put-out" : (lookUp(REASON, code) ?? "turned-down"));
      if (code === "no-call") {
        // Nothing that was said is thrown away, and nothing more is listened to.
        this.noCall = true;
        this.tones.session("nobody", false);
        this.changeMic();
        this.tell("call");
        this.retry = setTimeout(() => void this.enter(), NO_CALL_MS);
        return;
      }
      // With a reason this page has lost its place, and the hub waits for a press.
      if (code === "busy" && !this.back && !(error as CallError).why)
        return this.waitForPlace(error as CallError);
      void this.link.close();
      this.endSound();
      this.isOut = code === "busy";
      const why = isPutOut ? PROBLEM.putOut : PROBLEM.elsewhere;
      this.finish(this.isOut ? why : (error as Error).message);
    }
  }

  /** An answer can get lost although the connection stays. The hub knows the same request by its id
   *  and only answers it again, so asking once too often does no harm. */
  private async askToJoin(fields: { type: string; [field: string]: unknown }): Promise<Frame> {
    const id = randomId("r");
    // By this clock the hub tells what was said before the join. If the first request got lost, the
    // time of the repeated one counts.
    const ask = () => this.send({ ...fields, clock: Date.now(), id });
    let wait = JOIN_AGAIN_MS;
    const later = () => {
      if (this.instead && Date.now() - this.pressedAt >= PRESS_MS) return this.endPress();
      if (!this.quiet && !this.hubGone) {
        this.fails("asking", "no-answer");
        ask();
        wait = Math.min(2 * wait, JOIN_AGAIN_MOST_MS);
      }
      again = setTimeout(later, wait);
    };
    let again = setTimeout(later, wait);
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        ask();
      });
    } finally {
      clearTimeout(again);
    }
  }

  /** Only now is it known which call this is. Whether it has to be joined with another stream: sound
   *  that waits goes to its own call and to no other. */
  private changeVoice(call: string): boolean {
    const waits = this.unsent.byCall(call, this.name);
    if (waits ? waits === this.voice : !this.unsent.has(this.voice)) return false;
    this.voice = waits ?? new Voice();
    return true;
  }

  // Frames

  /** What the hub has said it can do. */
  knows(what: string): boolean {
    return this.can.includes(what);
  }

  /** An older hub would count every reply as heard. */
  get canChat(): boolean {
    return this.knows("played.doubt");
  }

  /** For the hub's log. Whether it was sent: an older hub doesn't know it. */
  note(fields: object): boolean {
    if (this.phase !== "in" || this.quiet || this.hubGone || !this.can.includes("page.note"))
      return false;
    this.send({ type: "page.note", ...fields });
    return true;
  }

  private send(fields: { type: string; [field: string]: unknown }): void {
    this.link.send({ v: 1, ...fields });
  }

  request(fields: { type: string; [field: string]: unknown }): Promise<Frame> {
    const id = randomId("r");
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ ...fields, id });
    });
  }

  /** `onComment` tells how it went. */
  comment(fields: Comment): void {
    this.deliver({ type: "task.comment", id: randomId("c"), ...fields });
  }

  /** The hub gives it back as an entry. `onTyped` tells how it went. */
  type(text: string): void {
    this.transcript.userAt = Date.now();
    // What it means for a reply that waits for the connection, the hub decides: only an order
    // to be silent stops it. It gets the text right after the join.
    this.deliver({ type: "typed", id: randomId("t"), at: Date.now(), text });
  }

  /** Stops the reply without speaking. It counts as if the user had typed "stop". */
  stopReply(): void {
    // It may have just ended by itself. Then the press is for the reply that comes next, if any.
    if (!this.sound.isPlaying && !this.replyComes) return;
    // In this order: a reply that ends here first would count as heard to its end.
    this.type("stop");
    this.lastReply.pushAside();
    this.sound.stop();
  }

  private get replyComes(): boolean {
    return this.transcript
      .sorted()
      .some(
        ({ id, state }) => state === "waiting" || (state === "playing" && !this.sound.isOver(id)),
      );
  }

  /** Typed text that the hub has not confirmed. */
  get typedOpen(): string[] {
    const typed = [...this.unconfirmed.values()].filter((frame) => frame.type === "typed");
    return typed.map((frame) => String(frame.text));
  }

  get anyUnconfirmed(): boolean {
    return this.unconfirmed.size > 0;
  }

  /** What the user has written goes one way, whether typed or about a task: none of it gets lost. */
  private deliver(frame: Unsent): void {
    this.unconfirmed.set(frame.id, frame);
    this.changedUnconfirmed();
    if (this.phase === "in") this.send(frame);
    else this.kept.add(frame.id);
  }

  private delivered(frame: Unsent, result: Frame | Error): void {
    if (frame.type === "typed") this.onTyped(String(frame.text), result);
    else this.onComment(frame as unknown as Comment, result);
  }

  private changedUnconfirmed(): void {
    saveUnsent([...this.unconfirmed.values()]);
    this.tell("live");
  }

  /** What an earlier page of this tab could not get rid of. */
  private takeUnsent(back: boolean): void {
    for (const frame of loadUnsent()) {
      if (back) this.unconfirmed.set(frame.id, frame);
      // It may be another call now, so the user decides.
      else this.delivered(frame, unsure());
    }
    this.changedUnconfirmed();
  }

  private failPending(): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of waiting) reject(new CallError("lost", "The connection was lost."));
  }

  private fromHub(frame: Frame): void {
    if (!this.inCall) return; // The connection stays for a moment after hanging up.
    if (["call.state", "entry", "play", "tasks"].includes(frame.type)) this.signals.alive();
    switch (frame.type) {
      case "ok":
      case "error": {
        const re = frame.re ?? "";
        const result =
          frame.type === "ok"
            ? frame
            : new CallError(
                String(frame.code),
                String(frame.text ?? frame.code),
                frame.same === true,
                typeof frame.who === "string" ? frame.who.slice(0, 100) : "",
                String(frame.why ?? ""),
              );
        const pending = this.pending.get(re);
        this.pending.delete(re);
        if (result instanceof Error) pending?.reject(result);
        else pending?.resolve(result);
        const written = this.unconfirmed.get(re);
        if (!written) return;
        this.unconfirmed.delete(re);
        this.delivered(written, result); // First: a refused text has to be kept before it is let go.
        this.changedUnconfirmed();
        return;
      }
      case "hub.gone":
        if (this.hubGone) return;
        this.hubGone = true;
        this.restartSince ||= Date.now();
        this.away();
        this.tones.broken();
        this.flowing = false; // The sound is kept and sent to the new hub.
        this.sound.pause(true);
        return this.tell("call");
      case "hub.new":
        this.tones.broken();
        return void this.enter();
      case "call.state":
        return this.takeState(frame);
      case "page.replaced":
        // It doesn't come back by itself: the two would throw each other out in turn.
        this.endSound();
        this.isOut = true;
        this.finish(frame.why === "put-out" ? PROBLEM.putOut : PROBLEM.elsewhere, true);
        dropTranscript(); // The call goes on elsewhere.
        return void this.link.close();
      case "words.taken":
        return this.signals.taken(Number(frame.through));
      case "history":
        return void this.takeHistory(frame);
      case "entry":
        return this.takeEntry(frame.entry as Entry);
      case "live": {
        const text = String(frame.text ?? "");
        if (text) {
          this.live.set(String(frame.who), text);
          if (frame.who === this.me) this.transcript.userAt = Date.now();
          this.lastSpeech = Date.now();
        } else this.live.delete(String(frame.who));
        return this.tell("live");
      }
      case "tasks":
        this.tasksKnown = true;
        this.tasks = named<Task>(frame.tasks, "title").map(wholeTask);
        this.tasksLeftOut = Array.isArray(frame.tasks) ? frame.tasks.length - this.tasks.length : 0;
        this.tasksOlder = Number.isInteger(frame.leftOut) ? Math.max(0, Number(frame.leftOut)) : 0;
        return this.tell("tasks");
      case "audio.done":
        if (frame.stream === this.voice.stream) this.outbox.settle(Number(frame.through));
        return;
      case "quiet":
        this.hush(frame.on === true);
        return this.tell("call");
      case "play":
        // Not later either: what was held back is not said into the room when somebody comes.
        if (this.hushed) return this.sound.stop(String(frame.entry));
        if (this.chat) {
          if (frame.n === 0 || frame.from !== undefined) this.onlyShow(String(frame.entry));
          return;
        }
        if (this.waitsForReply && frame.n === 0) {
          this.numbers.toReply = Date.now() - this.waitsForReply;
          this.waitsForReply = 0;
        }
        if (frame.n === 0 || frame.from !== undefined) this.sound.wake();
        return this.sound.play({
          entry: String(frame.entry),
          n: Number(frame.n),
          pcm: frame.pcm as string | undefined,
          last: frame.last === true,
          from: typeof frame.from === "number" ? frame.from : undefined,
        });
      case "play.level":
        return this.sound.level(Number(frame.level), Number(frame.ms));
      case "play.stop":
        return this.sound.stop(String(frame.entry));
    }
  }

  /** Instead of playing it. The hub waits for an end before it goes on, and must not take it for
   *  heard: its sound didn't run. */
  private onlyShow(entry: string): void {
    this.lastSpeech = Date.now();
    if (this.phase === "in")
      this.send({ type: "played", entry, ms: 0, end: true, doubt: ["stopped"] });
    this.sound.stop(entry); // Not later either, when the voice is back.
  }

  /** The first one after a join decides whether the microphone goes on. */
  private takeState(frame: Frame): void {
    const first = !this.known;
    const before = this.nobody;
    this.known = true;
    this.notAway();
    this.tones.session(frame.session as CallState["session"]);
    this.state = callState(frame);
    const sessions = this.state.people.filter((person) => person.kind === "agent");
    if (sessions.length) {
      this.sessionWasHere ||= this.state.session !== "nobody";
      this.sessionName = (sessions.length === 1 && sessions[0]!.name) || SESSION;
    }
    const restarts = this.state.session === "restarting" && !this.state.cannotAnswer;
    this.restartSince = restarts ? this.restartSince || Date.now() : 0;
    this.showWaiting();
    if (first) this.tell("transcript"); // Now it is known who the user is.
    if (first || before !== this.nobody) {
      this.flowing = !this.nobody;
      // `held` goes before the sound that was kept, so that it counts as held; closing goes after it.
      const open = this.mic === "open";
      if (open) this.changeMic(first);
      if (this.flowing) this.sendWaiting();
      if (!open) this.changeMic(first);
    }
    this.tell("call");
  }

  /** The user's own words, also from an earlier visit, when the hub gave them another id. */
  isMine({ who }: Entry): boolean {
    if (typeof who?.name !== "string" || who.kind === "agent") return false;
    const name = this.state?.people.find((person) => person.id === this.me)?.name ?? this.name;
    return who.id === this.me || who.name.toLowerCase() === name.toLowerCase();
  }

  setUnheard(on: boolean): void {
    this.transcript.withUnheard = on;
    this.tell("transcript");
  }

  /** If no reply can be heard, none is held back from the chat. The sound may be off only for a
   *  moment, for example while it starts. */
  private showWaiting(): void {
    const cannot = () => this.sound.silent || this.state?.speech === "down";
    if (this.unheardTimer || !cannot()) return;
    this.unheardTimer = setTimeout(() => {
      this.unheardTimer = undefined;
      if (cannot() && this.transcript.showWaiting()) this.tell("transcript");
    }, SILENT_MS);
  }

  private hush(on: boolean): void {
    this.hushed = on;
    this.spokeHushed = this.saidHere = false;
    if (on) this.sound.hush();
  }

  /** The user has pressed something. Never called for what the page does by itself. */
  userIsHere(): void {
    if (!this.hushed || this.saidHere || this.phase !== "in") return;
    this.saidHere = true;
    this.send({ type: "here" });
  }

  private takeEntry(entry: Entry): void {
    if (entry.kind === "words" && !entry.typed && entry.seq !== undefined && this.isMine(entry))
      this.signals.said(entry.seq);
    if (this.held || this.live.has(this.me) || (entry?.kind === "words" && this.isMine(entry)))
      this.transcript.userAt = Date.now();
    // While it is quiet, nothing is said, but it has to be there to read later.
    this.transcript.add([entry], { all: this.hushed });
    this.showWaiting();
    if (entry?.kind === "words") {
      this.live.delete(entry.who?.id);
      if (this.isMine(entry) && !entry.unclear) {
        this.numbers.lastWords = Date.now();
        this.waitsForReply = Number(entry.end ?? entry.at);
      }
      if (this.hushed) {
        this.spokeHushed = true;
        this.tell("call");
      }
      this.lastSpeech = Date.now();
      this.tell("live");
    }
    this.changedTranscript();
  }

  /** Asks for one older portion after the other until everything is there. */
  private async takeHistory(first: Frame): Promise<void> {
    const round = this.round;
    let portion = first;
    for (;;) {
      this.transcript.add(portion.entries, { all: this.hushed, old: true });
      this.changedTranscript();
      if (portion.more !== true || typeof portion.before !== "string") return;
      // The hub answers a repeated join a second time, but one walk is enough.
      if (portion === first && this.walked) return;
      this.walked = true;
      const before = portion.before;
      try {
        portion = await this.request({ type: "history.get", before, limit: 100 });
      } catch {
        return; // The next join begins again.
      }
      if (round !== this.round || portion.before === before) return;
    }
  }

  private changedTranscript(): void {
    this.tell("transcript");
    this.saving ??= setTimeout(() => this.save(), 1_000);
  }

  private save(): void {
    clearTimeout(this.saving);
    this.saving = undefined;
    if (!this.id) return;
    saveTranscript(this.transcript.packed(this.id, MOST_TRANSCRIPT));
    saveUnheard(this.id, this.transcript.unheard);
  }

  // The user's voice

  /** With the button. Push to talk has no tones: they would be in the way of each sentence. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.mutedByWait = false;
    if (this.waits) this.pressed();
    this.changeMic();
    this.signal(muted ? "muted" : "unmuted");
  }

  setPush(push: boolean): void {
    clearTimeout(this.tail);
    this.pushes = push;
    this.held = this.muted = this.mutedByWait = false;
    this.changeMic();
  }

  /** Call this in a press, for the way back to the voice. */
  setChat(chat: boolean): void {
    if (chat === this.chat || !this.inCall) return;
    clearTimeout(this.tail);
    this.held = false;
    this.chat = chat;
    const { current } = this.sound;
    if (chat && current) this.onlyShow(current);
    if (chat) this.sound.stop();
    this.sound.setChat(chat);
    this.changeMic();
    this.tell("call");
  }

  hold(held: boolean): void {
    clearTimeout(this.tail);
    if (!held) {
      if (this.held) this.tail = setTimeout(() => this.letGo(), TAIL_MS);
      return;
    }
    if (this.held || !this.push || !this.inCall) return;
    this.tooSoonAt = 0;
    this.held = true;
    this.transcript.userAt = Date.now();
    this.changeMic();
    // The hub stops the reply too, but this is sooner. In this order, as in `stopReply`.
    if (this.sound.isPlaying) this.sound.stop();
    this.lastReply.pushAside();
  }

  /** At once, without the rest of a word. */
  letGo(): void {
    clearTimeout(this.tail);
    if (!this.held) return;
    this.tooSoonAt = this.opening ? Date.now() : 0;
    this.held = false;
    this.changeMic();
  }

  /** Closing is told to the hub after the last sound; opening before the first. */
  private changeMic(joined = false): void {
    if (this.phase === "out") return;
    this.wantsMic = this.mic !== "open" ? this.mic : this.held ? "held" : "open";
    // Before the first join there is nobody to hear it, so nothing is kept either.
    const open = this.mic === "open" && !this.nobody && this.back;
    if (open || joined) this.sendMic();
    if (open && !this.listening) {
      this.heardAt = this.openedAt = Date.now();
      this.reopens = this.held ? this.sound.mustOpen : this.sound.isReleased;
    }
    if (!open) this.reopens = false;
    if (!open || !this.listening) this.micRuns = false;
    this.listening = open;
    // On a computer muting is for a moment, and the first word afterwards should be whole.
    const mayClose = this.mic === "push" || (this.mic === "muted" && isPhone());
    this.sound.setOpen(open, this.held, mayClose);
    // The sound thread says when it has closed. If it can't, the hub is told all the same.
    if (!open) setTimeout(() => this.sendMic(), 300);
    if (!open) this.micLevel = 0;
    this.tell("mic");
    this.tell("sound");
  }

  private sendMic(): void {
    if (this.phase !== "in" || !this.known || this.sentMic === this.wantsMic) return;
    this.sentMic = this.wantsMic;
    if (this.wantsMic === "held") this.send({ type: "mic", open: true, held: true });
    else if (this.wantsMic === "open") this.send({ type: "mic", open: true });
    else this.send({ type: "mic", open: false, why: this.wantsMic });
  }

  private fromMicrophone(samples: Int16Array, level: number): void {
    if (this.phase === "out" || this.deaf) return;
    // A browser slows the timers of a hidden page down, but not the sound.
    if (this.awaySince && Date.now() - this.awaySince >= DEAF_MS) return this.goDeaf();
    if (level > 0) this.heardAt = Date.now();
    if (level > 0 && this.listening && !this.micRuns) {
      this.micRuns = true;
      if (this.reopens) this.numbers.micOpening = Date.now() - this.openedAt;
      this.tell("mic");
    }
    if (level > LOUD) this.loudAt = Date.now();
    const frame = this.outbox.add(toBase64(samples), Date.now(), level > LOUD, !this.flowing);
    if (this.flowing) this.sendSound(frame);
    this.micLevel = this.mic === "open" && !this.nobody ? level : 0;
    this.tell("sound");
  }

  private sendWaiting(): void {
    for (const sound of this.outbox.waiting()) {
      this.sendSound(sound);
      if (!this.voice.ends.has(sound.n)) continue;
      // Else a sentence from before "Hang up" and one from now could become one.
      this.send({ type: "mic", open: false, why: "reload" });
      if (this.sentMic === "held") this.send({ type: "mic", open: true, held: true });
    }
  }

  private sendSound({ n, at, pcm }: { n: number; at: number; pcm: string }): void {
    this.send({ type: "audio", stream: this.voice.stream, n, at, pcm });
  }

  /** Without speech nobody knows whether loud sound is words or a fan. The page doesn't reload into
   *  somebody's words. */
  get mayBeSpeaking(): boolean {
    const { outbox, state } = this;
    return (
      this.flowing &&
      state?.speech === "down" &&
      outbox.anyLoud &&
      Date.now() - outbox.lastLoud < STILL_MS
    );
  }

  /** Nothing the user said would be lost by a reload now. Without a connection silence may go. */
  settled(before: number): boolean {
    // Without speech there is no result. The hub has the sound and keeps it until speech is back.
    if (this.flowing && this.state?.speech === "down") return !this.mayBeSpeaking;
    if (this.outbox.anyLoud) return false;
    return !this.flowing || this.outbox.settledBefore(before);
  }

  /** A connection can be dead for seconds before the page notices. The hub's answer proves that
   *  everything sent before the question has arrived. */
  async hubHasAll(): Promise<boolean> {
    if (!this.flowing) return false;
    const answer = this.request({ type: "history.get", limit: 1 }).then(
      () => true,
      () => false,
    );
    const late = new Promise<boolean>((done) => setTimeout(done, ANSWER_MS, false));
    return (await Promise.race([answer, late])) && this.flowing;
  }

  /** The microphone is on, but not even noise comes from it. */
  get micDead(): boolean {
    return this.givesNothing(DEAD_MS);
  }

  /** It was just opened and gives pure silence, such as a muted headset, or a slow one. */
  get micSlow(): boolean {
    return this.opening && this.givesNothing(SLOW_MS);
  }

  private givesNothing(ms: number): boolean {
    return this.listening && this.sound.microphone === "on" && Date.now() - this.heardAt > ms;
  }

  /** Something was said, and its words are not there yet. */
  get workingOutWords(): boolean {
    return !this.nobody && this.live.size === 0 && this.outbox.unsettledLoud(Date.now(), 2_500);
  }
}
