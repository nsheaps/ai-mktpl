// The sound that comes from the pages, until it is settled as words, noise or silence.
// It is kept in memory only and never written to disk.
import type { Frame } from "./frames";

/** Ten minutes of 100 ms each. */
const MOST_FRAMES = 6000;

export interface Stream {
  id: string;
  call: string;
  /** Who is speaking. */
  person: string;
  /** Everything up to here is settled. */
  done: number;
  /** The last frame that has arrived. */
  last: number;
  /** When its page joined last, by the clock of the page and by that of the hub. An older page doesn't say. */
  joined?: { page: number; hub: number } | undefined;
  /** If it doesn't say: sound up to here is from before that, but nobody knows how old it is. */
  before?: number | undefined;
  /** When its newest sound was recorded, by the clock of the page. */
  at?: number;
  open: boolean;
  /** A button is held, so everything in it counts, a short "Mm" too. */
  held: boolean;
  frames: { n: number; frame: Frame }[];
}

export class Sound {
  private streams = new Map<string, Stream>();

  /** A page has joined with this stream: a new one, or the same after a new connection. */
  join(id: string, call: string, person: string, done: number, open: boolean): Stream {
    const known = this.streams.get(id);
    if (known && known.call === call) {
      known.person = person;
      known.done = Math.max(known.done, done);
      known.open = open;
      known.held = false;
      return known;
    }
    const stream: Stream = { id, call, person, done, last: done, open, held: false, frames: [] };
    this.streams.set(id, stream);
    return stream;
  }

  get(id: unknown): Stream | undefined {
    return typeof id === "string" ? this.streams.get(id) : undefined;
  }

  /** Returns false for sound that is here already; it must not reach the same speech process twice. */
  add(stream: Stream, n: number, frame: Frame): boolean {
    if (n <= stream.last) return false;
    stream.last = n;
    if (typeof frame.at === "number") stream.at = frame.at;
    // New sound opens the stream by itself.
    stream.open = true;
    stream.frames.push({ n, frame });
    if (stream.frames.length > MOST_FRAMES) stream.frames.shift();
    return true;
  }

  /** Sound that nobody may hear. It is settled as soon as everything before it is. */
  ignore(stream: Stream, n: number): void {
    stream.last = Math.max(stream.last, n);
    stream.open = false;
    this.settle(stream, stream.done);
  }

  settle(stream: Stream, through: number): void {
    stream.done = Math.max(stream.done, Math.min(through, stream.last));
    stream.frames = stream.frames.filter(({ n }) => n > stream.done);
    // Behind the last frame that waits for speech there is only sound that was ignored.
    if (stream.frames.length === 0 && !stream.open) stream.done = stream.last;
  }

  /** Everything that a new speech process has to hear. */
  unsettled(): Stream[] {
    return [...this.streams.values()].filter((stream) => stream.frames.length > 0 || stream.open);
  }

  /** Forgets streams of earlier loads of the page once nothing of them is open. */
  forget(isCurrent: (stream: Stream) => boolean): void {
    for (const stream of this.streams.values())
      if (stream.frames.length === 0 && !isCurrent(stream)) this.streams.delete(stream.id);
  }

  ofCall(call: string): Stream[] {
    return [...this.streams.values()].filter((stream) => stream.call === call);
  }
}
