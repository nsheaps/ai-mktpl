import type { Recogniser, Voice } from "./engine.ts";
import { RecogniserWithFallback, Voices } from "./fallback.ts";
import { audio, BadFrame, type Frame, FRAME_MS, type Send, text } from "./frames.ts";
import { Listener } from "./listener.ts";
import type { Note } from "./log.ts";
import { MacVoice, noMacVoice } from "./macvoice.ts";
import { WithVietnamese } from "./nemotron.ts";
import { Parakeet } from "./parakeet.ts";
import { Phonon } from "./phonon.ts";
import { IMOGEN, type Settings } from "./settings.ts";
import { Speaker } from "./speaker.ts";
import { Status } from "./status.ts";
import { Whisper } from "./whisper.ts";

export type Engines = {
  recogniser: Recogniser;
  voice: Voice;
  /** Why the second recogniser is in use, if it is. */
  told?: { why: string };
  /** Has to know when a reply plays. */
  both?: WithVietnamese;
};

export function engines(settings: Settings, status: Status, note: Note = () => {}): Engines {
  const { engine, fallback, models, language, macVoices } = settings;
  const told = { why: "" };
  let simpler = false;
  let onlyEnglish = "";
  status.use({ engine, voice: settings.voices.default });
  const whisper = new Whisper(models.whisper);
  const english = new Parakeet(models.parakeet);
  const both =
    language === "en"
      ? undefined
      : new WithVietnamese(english, models.nemotron, (error) => {
          note(error ? "english-only" : "vietnamese-again", error ? { why: error } : {});
          onlyEnglish = error && `Only English is understood right now: ${error}`;
          if (simpler) return; // the reason for Whisper stays, and Whisper knows only English anyway
          told.why = onlyEnglish;
          status.says("hearing", told.why);
        });
  const spare = macVoices || !settings.spare.startsWith("mac:") ? settings.spare : IMOGEN;
  const usual = both ?? english;
  const withWhisper = () =>
    new RecogniserWithFallback(usual, whisper, (why) => {
      simpler = why !== "";
      told.why = why || onlyEnglish;
      status.use({ engine: simpler ? "whisper" : "parakeet" });
      note(simpler ? "simpler-recogniser" : "usual-recogniser", simpler ? { why } : {});
      status.ready("hearing", told.why);
    });
  return {
    recogniser: engine === "whisper" ? whisper : fallback === "whisper" ? withWhisper() : usual,
    voice: new Voices(
      { phonon: new Phonon(), mac: macVoices ? new MacVoice() : noMacVoice },
      spare,
      (state, why = "", voice) => {
        if (voice) status.use({ voice });
        status[state]("voice", why);
      },
      !spare.startsWith("mac:"),
    ),
    told,
    both,
  };
}

const SIGN_MS = 10_000;
const HANGS_MS = 60_000;

/** Hands the frames of the hub to the two halves of this part. */
export class Service {
  readonly listener: Listener;
  readonly speaker: Speaker;
  private readonly timer: ReturnType<typeof setInterval>;
  private warming = false;
  private sentAt: number;
  private soundAt = 0;

  constructor(
    private readonly engines: Engines,
    readonly status: Status,
    private readonly settings: Settings,
    to: Send,
    note?: Note,
    private readonly now = Date.now,
  ) {
    this.sentAt = now();
    const send: Send = (frame) => {
      this.sentAt = this.now();
      to(frame);
    };
    this.speaker = new Speaker(engines.voice, send, settings.voices, now, note);
    if (engines.both)
      engines.both.replying = () => this.speaker.between(now() - FRAME_MS, now()) !== "";
    this.listener = new Listener({
      engine: engines.recogniser,
      send,
      note,
      now,
      least: settings.least,
      playing: (from, to, close) => this.speaker.between(from, to, close),
      failing: (why) => (why === undefined ? this.canHear() : status.down("hearing", why)),
    });
    this.timer = setInterval(() => this.tick(), 500);
  }

  /**
   * The hub replaces this process if sound waits and nothing comes for a minute. So it gets a sign
   * of life, but not while a recognition hangs: then being replaced is the way out.
   */
  tick() {
    this.listener.tick();
    if (this.now() - this.sentAt < SIGN_MS || this.listener.waiting >= HANGS_MS) return;
    if (this.soundAt < this.sentAt && !this.listener.busy) return;
    this.sentAt = this.now();
    this.status.send();
  }

  /** Throws `BadFrame`. A type that is not known is ignored. */
  frame(frame: Frame) {
    switch (frame.type) {
      case "audio":
        this.soundAt = this.now();
        return this.listener.audio(audio(frame));
      case "mic": {
        if (typeof frame.open !== "boolean") throw new BadFrame("bad-frame", "open is missing.");
        const stream = frame.stream === undefined ? undefined : text(frame, "stream");
        return this.listener.mic(frame.open, stream, frame.held === true);
      }
      case "say.make": {
        const form = text(frame, "form");
        if (form !== "spoken" && form !== "written")
          throw new BadFrame("bad-frame", "form must be spoken or written.");
        const voice = frame.voice === undefined ? undefined : text(frame, "voice");
        return this.speaker.make(text(frame, "entry"), text(frame, "text"), form, voice);
      }
      case "say.drop":
        return this.speaker.drop(text(frame, "entry"));
      case "playing":
        if (typeof frame.on !== "boolean") throw new BadFrame("bad-frame", "on is missing.");
        return this.speaker.playing(text(frame, "entry"), frame.on);
    }
  }

  /** Loads both engines before the first word, and says at once if something is missing. */
  async warm() {
    this.status.send();
    if (this.warming) return;
    this.warming = true;
    try {
      const voice = this.settings.voices.default ?? this.settings.spare;
      await Promise.all([
        this.engines.recogniser.recognise(new Int16Array(16_000)),
        // The voice tells its own state, and is tried again with the next reply.
        this.engines.voice.speak("Hello.", voice, new AbortController().signal).catch(() => {}),
      ]);
      this.canHear();
    } catch (error) {
      this.status.down("hearing", (error as Error).message);
      setTimeout(() => void this.warm(), 10_000).unref();
    } finally {
      this.warming = false;
    }
  }

  private canHear() {
    this.status.ready("hearing", this.engines.told?.why);
  }

  reset() {
    this.listener.reset();
    this.speaker.reset();
  }

  async close() {
    clearInterval(this.timer);
    this.reset();
    await Promise.all([this.engines.recogniser.close(), this.engines.voice.close()]);
  }
}
