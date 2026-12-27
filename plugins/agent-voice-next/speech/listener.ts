import { isStop, unclear, withoutEcho, words } from "./echo.ts";
import type { Heard, Recogniser } from "./engine.ts";
import { type Audio, FRAME_BYTES, FRAME_MS, join, type Send } from "./frames.ts";
import { type Kind, Level, loudness } from "./level.ts";

const BEFORE = 3; // frames kept from before the first sound
const AFTER = 3; // frames of silence given to the recogniser after the last sound
const LEAST = 3; // frames of an utterance before live words are looked for
const PAUSE = 10; // frames without sound that end an utterance
const WORDLESS = 25; // frames of sound without a new word that end it
const PROBE = 10; // frames of faint sound that are looked at together with the 10 before
const LONG = 400; // frames; from here on a short pause is enough to end it
const LONGEST = 600; // frames; then it is cut at the quietest moment, and the next one goes on
const AGAIN = 25; // last frames that are recognised once more while a reply plays
const SEAM = 100; // frames in which that moment is looked for
const CERTAIN = 0.95;
const CERTAIN_OVER_REPLY = 0.98;
const CERTAIN_STOP = 0.98; // then "stop" counts however short its sound
/**
 * For any other word that comes alone. 453 short words of generated voices had at least 0.63. No made-up noise
 * became such a word, so nothing shows yet how certain a false one is; the log will.
 */
const CERTAIN_ALONE = 0.5;
const STALLED_MS = 3000;
const FRAME = FRAME_BYTES / 2;
const RETRY_MS = [1000, 2000, 4000, 10_000];

type Got = Audio & { got: number; kind: Kind };

type Utterance = {
  id: string;
  stream: string;
  frames: Got[];
  held: boolean; // a button was held: whatever was said is meant
  goesOn: boolean; // the one before ended without a pause, so this is the rest of a sentence
  faint: boolean; // spoken so softly that faint sound counts
  first: number; // index of the first frame with sound
  last: number; // index of the last frame with sound
  upTo: number; // frames covered by the last recognition
  unsure?: string; // words that were not certain enough
  echoSure?: boolean; // only a certain echo takes back what was already told
  perhaps?: string; // of them, those that may be a word of the user or only a noise
  certain?: number; // of the last recognition
  over: boolean; // a reply may have been on the loudspeaker
  from: number; // recognition begins at this frame
  best: string; // most words of the user so far over a reply
  said: string; // the words last heard, with those of a reply
  maybe: boolean; // may be a misheard echo
  echo: string; // words of the reply that came back
  text: string; // words so far, without echo
  changed: number; // frames there were when the words changed last
  agreed: number;
  live: string; // sent last
};

export type ListenerOptions = {
  engine: Recogniser;
  send: Send;
  /** Words that may have been on the loudspeaker between two times of `now`; `close`: only those
   * that an echo of just this sound can have. */
  playing?: (from: number, to: number, close?: boolean) => string;
  least?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  note?: (event: string, values?: Record<string, number | string>) => void;
  /** Called with the reason while recognition fails, and without one when it works again. */
  failing?: (why?: string) => void;
};

/**
 * Sound in, words out. Everything is counted in frames of sound and not by the clock, so sound
 * that is sent again after a restart gives the same result. The clock is used for one thing only:
 * noticing that no more sound comes.
 */
export class Listener {
  private readonly o: Required<ListenerOptions>;
  private readonly tag = crypto.randomUUID().slice(0, 4);
  private count = 0;
  private stream = "";
  private newest = -1;
  private done = -1;
  private arrived = 0;
  private before: Got[] = [];
  private probed = 0; // how many of them were looked at and had no words
  private heldFor?: string; // the stream whose button is being held
  private open?: Utterance;
  private closed: Utterance[] = [];
  private rushed = -PAUSE; // the last frame of one that ended without a pause
  private level: Level;
  private working?: Promise<void>;
  private asked?: number; // when the recognition that runs now began
  private life = 0;
  private took = 0;
  private down = false;

  constructor(options: ListenerOptions) {
    this.o = {
      playing: () => "",
      least: 0.003,
      now: Date.now,
      sleep: (ms) => Bun.sleep(ms),
      ...options,
      note: options.note ?? (() => {}),
      failing: options.failing ?? (() => {}),
    };
    this.level = new Level(this.o.least);
  }

  audio(frame: Audio) {
    if (frame.stream !== this.stream) this.start(frame);
    if (frame.n <= this.newest) return; // sent again, and still here
    this.newest = frame.n;
    this.arrived = this.o.now();
    const got: Got = { ...frame, got: this.arrived, kind: this.level.kind(frame.pcm) };
    if (this.open) {
      this.open.frames.push(got);
      if (counts(got, this.open.faint)) this.open.last = this.open.frames.length - 1;
      this.endIfOver(this.open);
    } else {
      this.before.push(got);
      if (got.kind === "sound" || this.held) this.begin(this.before.length - 1);
      else {
        this.level.quiet();
        if (!this.hasFaint()) this.forget(BEFORE);
      }
    }
    this.work();
  }

  /**
   * Closed: what was said is complete. New sound opens it again by itself. `held`: a button is
   * being held, so no pause ends the utterance.
   */
  mic(open: boolean, stream = this.stream, held = false) {
    if (open) {
      if (held) this.heldFor = stream;
      else if (this.heldFor === stream) this.heldFor = undefined;
      return;
    }
    if (this.heldFor === stream) this.heldFor = undefined;
    if (stream !== this.stream) return;
    if (!this.open && this.hasFaint()) this.begin(this.firstFaint(), true);
    if (this.open) this.end(this.open, true);
    this.forget(0);
    this.work();
  }

  get busy() {
    return this.working !== undefined;
  }

  /** How long the recogniser has been at one piece of sound, in ms. */
  get waiting() {
    return this.asked === undefined ? 0 : this.o.now() - this.asked;
  }

  /** To be called about twice a second. */
  tick() {
    if (this.stream !== "" && this.o.now() - this.arrived >= STALLED_MS) this.mic(false);
  }

  /** Forgets everything: the hub is new, and the page sends again what is not settled. */
  reset() {
    this.life++;
    this.stream = "";
    this.newest = this.done = -1;
    this.rushed = -PAUSE;
    this.before = [];
    this.probed = 0;
    this.heldFor = undefined;
    this.open = undefined;
    this.closed = [];
    this.level = new Level(this.o.least);
  }

  /** Resolves when nothing is left to recognise. */
  async idle() {
    while (this.working) await this.working;
  }

  private start(frame: Audio) {
    this.mic(false, this.stream);
    this.stream = frame.stream;
    this.newest = this.done = frame.n - 1;
    this.rushed = -PAUSE;
    this.before = [];
  }

  private begin(first: number, faint = false) {
    const frame = this.before[first]!;
    this.open = {
      id: `u-${this.tag}-${++this.count}`,
      stream: this.stream,
      frames: this.before,
      held: this.held,
      goesOn: frame.n - this.rushed < PAUSE,
      over: false,
      faint,
      first,
      last: faint ? this.before.findLastIndex(isFaint) : first,
      upTo: 0,
      from: 0,
      best: "",
      said: "",
      maybe: false,
      echo: "",
      text: "",
      changed: first,
      agreed: 0,
      live: "",
    };
    this.before = [];
    this.probed = 0;
    const { id: utterance, stream } = this.open;
    this.o.send({ type: "heard.sound", stream, utterance, n: frame.n, at: frame.at });
  }

  private endIfOver(u: Utterance) {
    const length = u.frames.length;
    const wordless = length - u.changed >= WORDLESS && u.upTo - u.changed >= WORDLESS - 5;
    const pause = length - 1 - u.last >= (length < LONG ? PAUSE : 2);
    if (!this.held && (pause || wordless)) this.end(u);
    else if (length >= LONGEST) this.cut(u);
  }

  /** Somebody talks for a minute: a cut inside a word would lose it on both sides. */
  private cut(u: Utterance) {
    const from = u.frames.length - SEAM;
    let quietest = from;
    for (let i = from; i < u.frames.length - 1; i++)
      if (loudness(u.frames[i]!.pcm) < loudness(u.frames[quietest]!.pcm)) quietest = i;
    const rest = u.frames.splice(quietest + 1);
    u.last = quietest;
    // If the last recognition went over the cut, it has words that belong to the rest.
    if (u.upTo > u.frames.length) u.upTo = 0;
    u.from = Math.min(u.from, Math.max(0, quietest - AGAIN));
    this.closed.push(u);
    this.rushed = u.frames.at(-1)!.n;
    this.before = rest;
    this.probed = 0;
    this.begin(0);
    this.open!.last = rest.findLastIndex((f) => f.kind !== "silence");
  }

  /** `all`: no more sound follows, so what is faint at the end belongs to it, too. */
  private end(u: Utterance, all = false) {
    if (all)
      u.last = Math.max(
        u.last,
        u.frames.findLastIndex((f) => f.kind !== "silence"),
      );
    // The recogniser gets only a little after the last sound. If there is something faint after
    // that, it stays unsettled and is looked at next.
    const rest = u.frames.slice(u.last + 1 + AFTER);
    if (u.frames.length >= LONG) this.rushed = u.frames[u.last]!.n;
    this.closed.push(u);
    this.open = undefined;
    this.probed = 0;
    if (rest.some(isFaint)) {
      u.frames = u.frames.slice(0, u.last + 1 + AFTER);
      this.before = rest;
    } else this.before = rest.slice(-BEFORE);
  }

  private get held() {
    return this.heldFor === this.stream;
  }

  /** What was looked at already had no words, so they begin after it. */
  private firstFaint = () => this.before.findIndex((f, i) => i >= this.probed && isFaint(f));

  private hasFaint = () => this.firstFaint() !== -1;

  /** Drops all but the last `keep` frames that wait for a beginning, and settles them. */
  private forget(keep: number) {
    const drop = Math.max(0, this.before.length - keep);
    this.before.splice(0, drop);
    this.probed = Math.max(0, this.probed - drop);
    const through = this.beforeWaiting();
    if (keep === 0 || through - this.done >= 1000 / FRAME_MS) this.settle(through);
  }

  /** Up to here nothing waits any more. Not counted back from the newest: numbers may be missing. */
  private beforeWaiting = () => (this.before[0]?.n ?? this.newest + 1) - 1;

  private settle(through: number) {
    if (this.closed.length > 0 || through <= this.done) return;
    this.done = through;
    this.o.send({ type: "audio.done", stream: this.stream, through });
  }

  private work() {
    this.working ??= this.run().finally(() => {
      this.working = undefined;
      if (this.closed.length > 0 || this.wantsLive() || this.wantsProbe()) this.work();
    });
  }

  private async ask(pcm: Int16Array) {
    this.asked = this.o.now();
    try {
      return await this.o.engine.recognise(pcm);
    } finally {
      this.asked = undefined;
    }
  }

  private async run() {
    let failures = 0;
    for (;;) {
      const u = this.closed[0] ?? (this.wantsLive() ? this.open : undefined);
      if (!u && !this.wantsProbe()) return;
      const life = this.life;
      try {
        if (!u) await this.probe();
        else if (u === this.closed[0]) await this.finish(u);
        else await this.recognise(u, u.frames.length);
        if (life !== this.life) continue;
        failures = 0;
        if (this.down) {
          this.down = false;
          this.o.failing();
        }
      } catch (error) {
        if (life !== this.life) continue;
        // Never called a noise: the sound stays here, and the same piece is tried again.
        const text = error instanceof Error ? error.message : "Recognition failed.";
        this.down = true;
        this.o.note("recognition-failed", { failures: failures + 1 });
        this.o.failing(text);
        await this.o.sleep(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
      }
    }
  }

  private wantsLive(): boolean {
    const u = this.open;
    if (!u || u.upTo > u.last + AFTER - 1 || u.frames.length - u.first < LEAST) return false;
    const quiet = u.frames.length - 1 - u.last;
    const fresh = u.frames.length - u.upTo;
    return quiet >= AFTER || fresh >= Math.max(2, (this.took * 2) / FRAME_MS);
  }

  private wantsProbe(): boolean {
    return !this.open && this.before.length - this.probed >= PROBE && this.hasFaint();
  }

  /** Words may be as soft as the noise around them. Nothing counts as silence unheard. */
  private async probe() {
    const life = this.life;
    const list = [...this.before];
    const heard = await this.ask(join(list.map((f) => f.pcm)));
    // If an utterance has begun meanwhile, it has taken this sound over.
    if (life !== this.life || this.before[0] !== list[0]) return;
    const playing = this.o.playing(list[0]!.got, list.at(-1)!.got);
    if (withoutEcho(heard.text, playing, playing).text !== "") {
      // Any other doubt is for `recognise`, which tells of the word if it doesn't count.
      if (!isInvented(heard, true)) return this.begin(this.firstFaint(), true);
      this.o.note("faint", {
        ms: list.length * FRAME_MS,
        frames: list.filter((f) => f.kind !== "silence").length,
        certain: Number((heard.certain ?? 0).toFixed(3)),
        reply: playing === "" ? 0 : 1,
      });
    }
    // Half of it stays, because a word may lie across the cut.
    const drop = Math.max(0, list.length - PROBE);
    this.before.splice(0, drop);
    this.probed = list.length - drop;
    this.settle(this.beforeWaiting());
  }

  private async recognise(u: Utterance, upTo: number) {
    const life = this.life;
    const begun = performance.now();
    // After muting or a cut there is no silence at the end, and the last syllable could be missed.
    const missing = u === this.open ? 0 : Math.max(0, u.last + 1 + AFTER - upTo);
    const hear = (from: number) => {
      const sound = u.frames.slice(from, upTo).map((f) => f.pcm);
      return this.ask(join([...sound, new Int16Array(missing * FRAME)]));
    };
    const over = (from: number) =>
      this.o.playing(u.frames[Math.max(from, u.first)]!.got, u.frames[upTo - 1]!.got);
    const mine = (text: string, from: number) => {
      const last = u.frames[Math.min(Math.max(u.last, from), upTo - 1)]!.got;
      const now = this.o.playing(u.frames[Math.max(from, u.first)]!.got, last, true);
      return withoutEcho(text, over(from), now);
    };

    let playing = over(u.from);
    let heard = await hear(u.from);
    let own = mine(heard.text, u.from);
    // Parakeet writes only the reply if the sound begins with it, however loud the user is after
    // that. With a later beginning it hears the user.
    const again = upTo - AGAIN;
    if (playing !== "" && !u.held && again > u.from && !own.clear) {
      const late = await hear(again);
      const other = mine(late.text, again);
      if (other.clear && late.text !== "") {
        [heard, own, playing] = [late, other, over(again)];
        u.from = again;
      }
    }
    if (life !== this.life) return;
    this.took = performance.now() - begun;
    // A false word costs more while a reply plays, because it cuts the reply off.
    const enough = u.goesOn
      ? !isInvented(heard, playing !== "")
      : isSure(heard, loudFrames(u), playing !== "");
    let text = enough ? own.text : "";
    u.maybe = (own.doubt || (u.from > 0 && playing !== "")) && !u.held;
    if (playing !== "" && own.clear && words(text).length > words(u.best).length) u.best = text;
    if (u.held) text = heard.text || (heard.doubt ?? "");
    // Words of the reply are an echo, however certain. Nobody has to be asked about them.
    const echo = own.text === "" && heard.text !== "";
    u.unsure = enough || echo ? heard.doubt : heard.text;
    u.perhaps = enough || echo ? undefined : heard.text;
    u.certain = heard.certain;
    u.over ||= playing !== "";
    u.echo = echo && text === "" ? heard.text : "";
    u.echoSure = enough;
    const same = new Set(words(u.text));
    const agrees = words(text).some((word) => same.has(word));
    u.agreed = text === "" ? 0 : agrees ? u.agreed + 1 : 1;
    // An echo has words, too. Taken for wordless it would be cut in the middle of one.
    const said = words(heard.text).join(" ");
    if (said !== u.said) u.changed = upTo;
    u.said = said;
    u.text = text;
    u.upTo = upTo > u.frames.length ? 0 : upTo;
    if (u === this.open) {
      const going = playing !== "" && upTo - 1 - u.last < AFTER;
      const wait = !own.clear && (own.doubt || (going && unclear(text)));
      if (u.agreed >= this.o.engine.sure && text !== u.live && !wait) {
        u.live = text;
        this.o.send({ type: "heard.live", stream: u.stream, utterance: u.id, text });
      }
      this.endIfOver(u);
    }
  }

  private async finish(u: Utterance) {
    const life = this.life;
    // The last recognition while it was open usually has all of it. Then nobody waits for another.
    if (u.upTo < Math.min(u.last + 1 + AFTER, u.frames.length))
      await this.recognise(u, Math.min(u.last + 1 + AFTER, u.frames.length));
    if (life !== this.life) return;

    // Settled before it is told: if telling fails, it must not be told again and again.
    this.closed.shift();
    const through = u.frames.at(-1)!.n;
    if (u.stream === this.stream) this.done = Math.max(this.done, through);
    const base = { stream: u.stream, utterance: u.id };
    // Words that were certain enough to stop a reply are not taken back, unless all was an echo.
    if (u.echo && words(u.best).length > 1) {
      u.text = u.best; // the user was heard before the reply drowned them
      u.maybe = true;
    }
    const text = u.text || (u.echo && u.echoSure ? "" : u.live);
    const end = u.frames[u.last]!.at + FRAME_MS;
    if (text !== "") {
      const at = u.frames[u.first]!.at;
      this.o.send({
        type: "heard.final",
        ...base,
        text,
        at,
        end,
        through,
        ...(u.maybe ? { maybe: true } : {}),
      });
    } else {
      const why = u.echo ? "echo" : "noise";
      // So that a mistake can be noticed.
      const maybe = u.echo
        ? { text: u.echo }
        : u.unsure
          ? { text: u.unsure, maybe: true, ...(u.perhaps ? { perhaps: u.perhaps } : {}) }
          : {};
      if (u.unsure) this.o.note("unsure", { ms: u.frames.length * FRAME_MS });
      this.o.send({ type: "heard.nothing", ...base, why, end, through, ...maybe });
      if (why === "noise") this.level.wasNoise(join(u.frames.slice(u.first).map((f) => f.pcm)));
    }
    this.o.note("utterance", {
      ms: u.frames.length * FRAME_MS,
      took: Math.round(this.took),
      as: text !== "" ? "words" : u.echo ? "echo" : u.unsure ? "unsure" : "noise",
      words: words(text || u.echo || u.unsure || "").length,
      frames: loudFrames(u),
      loud: Number(Math.max(...u.frames.map((f) => loudness(f.pcm))).toFixed(4)),
      ...(u.certain === undefined ? {} : { certain: Number(u.certain.toFixed(3)) }),
      stop: isStop(text || u.echo || u.unsure || "") ? 1 : 0,
      reply: u.over ? 1 : 0,
    });
  }
}

/**
 * The most frames with sound in a row. A click has one or two, several clicks no more. So has a very soft
 * word sometimes: it isn't lost then, but doesn't count at once.
 */
function loudFrames(u: Utterance): number {
  let most = 0;
  let now = 0;
  for (const frame of u.frames) {
    now = counts(frame, u.faint) ? now + 1 : 0;
    most = Math.max(most, now);
  }
  return most;
}

/**
 * Whether these are words that somebody said. The recogniser writes a word over a click, too, and is
 * rarely in doubt about it. A false word costs more while a reply plays, because it cuts the reply off.
 */
function isSure(heard: Heard, loud: number, over: boolean): boolean {
  const { text, certain = 1, invented } = heard;
  const count = words(text).length;
  if (count === 0) return true;
  if (isInvented({ text, certain, invented }, over)) return false;
  // A lost "stop" is worse than an unneeded one. Only this word: a click taken for "no" must not stop a reply.
  if (words(text).join() === "stop" && (heard.certain ?? 0) >= CERTAIN_STOP) return true;
  if (count <= 2 && loud < 2) return false;
  return count > 1 || certain >= CERTAIN_ALONE || isStop(text);
}

/** One of the few words that the recogniser writes over noise, and not certain enough. */
const isInvented = ({ certain = 1, invented }: Heard, over: boolean) =>
  invented === true && certain < (over ? CERTAIN_OVER_REPLY : CERTAIN);

const isFaint = (frame: Got) => frame.kind === "faint";
const counts = (frame: Got, faint: boolean) =>
  frame.kind === "sound" || (faint && frame.kind === "faint");
