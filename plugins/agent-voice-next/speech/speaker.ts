import { Unusable, type Voice } from "./engine.ts";
import { bytes, FRAME_BYTES, join, msOf, type Send } from "./frames.ts";
import { type Piece, pieces } from "./spoken.ts";

const FRAME = FRAME_BYTES / 2;
const REMEMBER = 20;
/** How far the loudspeaker may be behind or ahead of what the hub has told. */
const LATE_MS = 1500;
const TAIL_MS = 400;
const EARLY_MS = 1000;

type Said = Piece & { from: number; until: number }; // ms in the sound of the reply

type Reply = {
  entry: string;
  pieces: Piece[];
  length: number;
  voice: string;
  stop: AbortController;
  said: Said[];
  n: number;
  ms: number;
  chars: number;
  over: boolean;
  on?: number;
  off?: number;
};

/** Text in, sound out in pieces. One reply at a time, in the order they came. */
export class Speaker {
  private replies = new Map<string, Reply>();
  private queue: Reply[] = [];
  private working?: Promise<void>;

  constructor(
    private readonly voice: Voice,
    private readonly send: Send,
    private readonly voices: Record<string, string> = {},
    private readonly now: () => number = Date.now,
    private readonly note: (
      event: string,
      values?: Record<string, number | string>,
    ) => void = () => {},
  ) {}

  make(entry: string, text: string, form: "spoken" | "written", voice = "default") {
    this.replies.get(entry)?.stop.abort();
    const reply: Reply = {
      entry,
      pieces: pieces(text, form),
      length: text.length,
      voice: this.voices[voice] ?? voice,
      stop: new AbortController(),
      said: [],
      n: 0,
      ms: 0,
      chars: 0,
      over: false,
    };
    this.replies.delete(entry);
    this.replies.set(entry, reply);
    for (const old of this.replies.keys()) {
      if (this.replies.size <= REMEMBER) break;
      if (this.replies.get(old)!.over) this.replies.delete(old);
      else break;
    }
    this.queue.push(reply);
    this.working ??= this.run().finally(() => (this.working = undefined));
  }

  /** Nothing of this reply is sent any more after this. Says how far it had got. */
  drop(entry: string) {
    const reply = this.replies.get(entry);
    if (!reply) return;
    reply.stop.abort();
    reply.over = true;
    const { n, ms, chars } = reply;
    // `n` is the last one that was made, so -1 if there is none.
    this.send({ type: "say.dropped", entry, n: n - 1, ms: Math.round(ms), chars });
  }

  playing(entry: string, on: boolean) {
    const reply = this.replies.get(entry);
    if (!reply) return;
    if (on) {
      reply.on = this.now();
      reply.off = undefined;
    } else reply.off = this.now();
  }

  /**
   * The words that may have come out of the loudspeaker between two times. When each word is
   * spoken is only estimated, so a margin is needed on both sides, a smaller one if `close`.
   */
  between(from: number, to: number, close = false): string {
    const found: string[] = [];
    for (const reply of this.replies.values()) {
      if (reply.on === undefined) continue;
      // What was recorded after the end is the user's, even if it repeats the reply. The sound
      // needs a moment through loudspeaker, room and microphone.
      if (reply.off !== undefined && from >= reply.off + TAIL_MS) continue;
      const start = from - reply.on - (close ? 900 : LATE_MS);
      const end = Math.min(to, reply.off ?? to) - reply.on + (close ? 400 : EARLY_MS);
      for (const { spoken, from: begin, until } of reply.said) {
        if (until < start || begin > end || until <= begin) continue;
        const list = spoken.split(/\s+/);
        const word = (ms: number) => ((ms - begin) / (until - begin)) * list.length;
        found.push(...list.slice(Math.max(0, Math.floor(word(start))), Math.ceil(word(end))));
      }
    }
    return found.join(" ");
  }

  reset() {
    for (const reply of this.replies.values()) reply.stop.abort();
    this.replies.clear();
    this.queue = [];
  }

  async idle() {
    await this.working;
  }

  private async run() {
    for (let reply = this.queue.shift(); reply; reply = this.queue.shift()) {
      try {
        await this.speak(reply);
      } catch (error) {
        if (reply.stop.signal.aborted) continue;
        reply.stop.abort(); // the piece that is made ahead isn't needed
        const text =
          error instanceof Unusable ? error.message : "The voice could not make the sound.";
        this.note("say-failed", { made: reply.n });
        this.send({ type: "say.failed", entry: reply.entry, text });
      } finally {
        reply.over = true;
      }
    }
  }

  private async speak(reply: Reply) {
    const { entry, stop } = reply;
    const make = (at: number) => {
      const piece = reply.pieces[at];
      const speak = () => this.voice.speak(piece!.spoken, reply.voice, stop.signal);
      const sound =
        piece &&
        speak().catch((error) => {
          // Once more, unless it can't help or a part is out: then the rest counts as failed.
          if (at > 0 || stop.signal.aborted || error instanceof Unusable) throw error;
          return speak();
        });
      sound?.catch(() => {}); // it is awaited below, perhaps later than it fails
      return sound;
    };
    let rest = new Int16Array(0);
    let next = make(0);
    for (const [i, piece] of reply.pieces.entries()) {
      const pcm = (await next)!;
      if (stop.signal.aborted) return;
      next = make(i + 1); // one ahead, so that there is no gap
      const from = reply.said.at(-1)?.until ?? 0;
      reply.said.push({ ...piece, from, until: from + msOf(pcm) });
      const all = join([rest, pcm]);
      const last = i === reply.pieces.length - 1;
      const start = reply.pieces[i - 1]?.to ?? 0;
      let at = 0;
      for (; all.length - at >= FRAME || (last && at < all.length); at += FRAME) {
        const part = all.subarray(at, at + FRAME);
        reply.ms += msOf(part);
        const share = Math.min(1, Math.max(0, (reply.ms - from) / msOf(pcm)));
        reply.chars = Math.round(start + (piece.to - start) * share);
        const sound = bytes(part).toString("base64");
        this.send({ type: "say.audio", entry, n: reply.n++, pcm: sound, chars: reply.chars });
      }
      rest = all.slice(Math.min(at, all.length));
    }
    if (!stop.signal.aborted)
      this.send({ type: "say.audio", entry, n: reply.n, last: true, chars: reply.length });
  }
}
