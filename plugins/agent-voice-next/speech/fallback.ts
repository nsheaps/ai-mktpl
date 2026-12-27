import { type Heard, Missing, type Recogniser, Unusable, type Voice } from "./engine.ts";

/** Gets what the user reads about the second choice while that is in use, and nothing once it isn't. */
export type Told = (why: string) => void;
/** Gets the state after each piece that was spoken or not. */
export type VoiceTold = (state: "ready" | "down", why?: string, voice?: string) => void;

const message = (error: unknown) => (error instanceof Error ? error.message : "It failed.");

/**
 * Uses the second recogniser only if the first can't be used at all, and stays with it then. If only
 * something is missing, it looks each time whether it has come.
 */
export class RecogniserWithFallback implements Recogniser {
  private current: Recogniser;
  private why = "";
  private missing = false;

  constructor(
    private readonly first: Recogniser,
    private readonly second: Recogniser,
    private readonly told: Told,
  ) {
    this.current = first;
  }

  get sure() {
    return this.current.sure;
  }

  async recognise(pcm: Int16Array): Promise<Heard> {
    if (this.current === this.second && !this.missing) return this.second.recognise(pcm);
    try {
      const heard = await this.first.recognise(pcm);
      if (this.current === this.second) this.back();
      return heard;
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      const heard = await this.second.recognise(pcm).catch((other) => {
        // What the setup brings is all that the user has to know.
        throw new Error(
          error instanceof Missing ? error.message : `${message(error)} ${message(other)}`,
        );
      });
      this.current = this.second;
      this.missing = error instanceof Missing;
      if (this.why !== message(error)) {
        this.why = message(error);
        this.told(`Using a simpler speech recognition (Whisper): ${this.why}`);
      }
      return heard;
    }
  }

  private back() {
    this.current = this.first;
    this.why = "";
    this.told("");
    void this.second.close().catch(() => {}); // it can start again
  }

  async close() {
    await Promise.all([this.first.close(), this.second.close()]);
  }
}

/**
 * The voices by name of their engine, `phonon:Imogen`. If one fails, `spare` speaks. If that can't be
 * one of the Mac's (`onlyText`), there may be no voice at all: then the replies stay text.
 */
export class Voices implements Voice {
  constructor(
    private readonly engines: Record<string, Voice>,
    private readonly spare: string,
    private readonly told: VoiceTold,
    private readonly onlyText = false,
  ) {}

  async speak(text: string, voice: string, signal: AbortSignal): Promise<Int16Array> {
    try {
      const sound = await this.one(text, voice, signal);
      this.told("ready", undefined, voice);
      return sound;
    } catch (error) {
      signal.throwIfAborted();
      const same = this.onlyText && voice === this.spare;
      const spare = same ? Promise.reject(error) : this.one(text, this.spare, signal);
      const sound = await spare.catch((other) => {
        signal.throwIfAborted();
        // Never "down" then: the hub would take back each reply at once, and none would be tried again.
        if (this.onlyText) this.told("ready", `Replies come only as text: ${message(other)}`);
        else this.told("down", message(other));
        throw other;
      });
      const [engine, name] = this.spare.split(":");
      const own = engine === "mac" ? "the Mac's own voice" : name;
      this.told("ready", `Using ${own}: ${message(error)}`, this.spare);
      return sound;
    }
  }

  async close() {
    await Promise.all(Object.values(this.engines).map((engine) => engine.close()));
  }

  private async one(text: string, voice: string, signal: AbortSignal): Promise<Int16Array> {
    const at = voice.indexOf(":");
    const engine = this.engines[voice.slice(0, at)];
    if (at < 1 || !engine) throw new Unusable(`There is no voice "${voice}".`);
    return engine.speak(text, voice.slice(at + 1), signal);
  }
}
