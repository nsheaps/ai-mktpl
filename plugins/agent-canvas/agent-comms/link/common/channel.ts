// Frames over one data channel: pieces, pings, and holding back when the line is full.
export type Frame = Record<string, unknown>;

/** What is needed from a data channel; the browser's and the Mac's differ in the details. */
export interface Pipe {
  send(text: string): void;
  buffered(): number;
}

export interface Timing {
  pingMs: number;
  /** Nothing has arrived for so long that the user should see it. */
  quietMs: number;
  lostMs: number;
}
export const TIMING: Timing = { pingMs: 1000, quietMs: 3000, lostMs: 15_000 };

// A piece has at most 16 KiB. One UTF-16 unit takes at most 3 bytes; one byte is the mark.
const PIECE_UNITS = Math.floor((16 * 1024 - 1) / 3);
/** The limit of a line on the hub's socket. */
export const MAX_FRAME = 1024 * 1024;
// `page` and `call` are added on the way to the hub.
const RESERVE = 1024;
// Only what waits here can be overtaken. More than this in the pipe, and on a slow line an answer
// takes many seconds to get past a long reply.
const FULL = 64 * 1024;
export const LOW = 32 * 1024;
/** The clock is looked at every second at least. After a longer gap this side has slept. */
const ASLEEP_MS = 5_000;

export function toPieces(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  do {
    let end = Math.min(start + PIECE_UNITS, text.length);
    const last = text.charCodeAt(end - 1);
    // Never cut a character that takes two units: half of it does not survive UTF-8.
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    pieces.push((end < text.length ? "1" : "0") + text.slice(start, end));
    start = end;
  } while (start < text.length);
  return pieces;
}

const encoder = new TextEncoder();

/** Whether a frame from a page can be passed on to the hub. */
export function fits(frame: Frame): boolean {
  const text = JSON.stringify(frame);
  if (text.length * 3 <= MAX_FRAME - RESERVE) return true;
  return encoder.encode(text).length <= MAX_FRAME - RESERVE;
}

/** The answer to a request that is too large; nothing for a frame that wants no answer. */
export function tooLarge(frame: Frame): Frame | undefined {
  if (frame.id === undefined) return undefined;
  return {
    v: 1,
    type: "error",
    re: frame.id,
    code: "too-large",
    text: "This is too long to send.",
  };
}

const isHistory = (frame: Frame) =>
  frame.type === "history" || (frame.type === "ok" && "entries" in frame);

export class Channel {
  private parts: string[] = [];
  private partsLength = 0;
  private held: Frame[] = [];
  private lastSent = Date.now();
  private lastReceived = Date.now();
  private readonly timer: ReturnType<typeof setInterval>;
  private ended = false;
  private quiet = false;
  private tickedAt = Date.now();
  /** The time this side has slept was left out once for the present silence. */
  private spared = false;

  constructor(
    private readonly pipe: Pipe,
    private readonly events: {
      frame: (frame: Frame) => void;
      lost: () => void;
      /** The clock of this side stood still for `ms`: the browser or the computer was asleep. */
      slept?(ms: number): void;
      quiet?: (quiet: boolean) => void;
    },
    private readonly timing: Timing = TIMING,
  ) {
    this.timer = setInterval(() => this.tick(), Math.min(1000, timing.pingMs / 4));
  }

  send(frame: Frame): void {
    if (this.ended) return;
    if (frame.type === "play.stop") {
      // The stop overtakes sound that is held back, and that sound must not follow it.
      this.held = this.held.filter((other) => other.type !== "play" || other.entry !== frame.entry);
    }
    if (this.mustWait(frame)) this.held.push(frame);
    else this.write(frame);
  }

  /** Call it when the line has room again. */
  low(): void {
    while (this.held.length > 0 && this.pipe.buffered() < FULL) this.write(this.held.shift()!);
  }

  received(text: string): void {
    if (this.ended) return;
    this.lastReceived = Date.now();
    this.spared = false;
    this.setQuiet(false);
    this.pingIfQuiet();
    this.partsLength += text.length - 1;
    if (this.partsLength <= MAX_FRAME) this.parts.push(text.slice(1));
    if (text[0] === "1") return;
    const whole = this.partsLength <= MAX_FRAME ? this.parts.join("") : null;
    this.parts = [];
    this.partsLength = 0;
    if (whole === null) return;
    let frame: unknown;
    try {
      frame = JSON.parse(whole);
    } catch {
      return;
    }
    if (frame !== null && typeof frame === "object" && !Array.isArray(frame)) {
      this.events.frame(frame as Frame);
    }
  }

  /** So long nothing has arrived. Both sides ping every second. */
  get silentMs(): number {
    return Date.now() - this.lastReceived;
  }

  /** Waits until everything is on its way, at most `ms`. */
  async drain(ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (Date.now() < until && (this.held.length > 0 || this.pipe.buffered() > 0)) {
      this.low();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  end(): void {
    this.ended = true;
    this.held = [];
    clearInterval(this.timer);
  }

  private mustWait(frame: Frame): boolean {
    const history = isHistory(frame);
    if (frame.type !== "play" && !history && frame.type !== "entry") return false;
    // An entry stays behind older history, because the later of two versions counts.
    if (frame.type === "entry") return this.held.some(isHistory);
    return this.held.length > 0 || this.pipe.buffered() > FULL;
  }

  private write(frame: Frame): void {
    this.lastSent = Date.now();
    try {
      for (const piece of toPieces(JSON.stringify(frame))) this.pipe.send(piece);
    } catch {
      this.fail();
    }
  }

  private pingIfQuiet(): void {
    if (Date.now() - this.lastSent >= this.timing.pingMs) this.write({ v: 1, type: "ping" });
  }

  private tick(): void {
    const now = Date.now();
    // The browser or the computer was asleep. What came meanwhile is only read after this, so the
    // silence proves nothing yet.
    if (now - this.tickedAt > ASLEEP_MS && !this.spared) {
      this.spared = true;
      this.events.slept?.(now - this.tickedAt);
      this.lastReceived = Math.max(this.lastReceived, now - this.timing.quietMs);
    }
    this.tickedAt = now;
    if (Date.now() - this.lastReceived >= this.timing.lostMs) return this.fail();
    this.setQuiet(Date.now() - this.lastReceived >= this.timing.quietMs);
    this.low();
    this.pingIfQuiet();
  }

  private setQuiet(quiet: boolean): void {
    if (quiet === this.quiet) return;
    this.quiet = quiet;
    this.events.quiet?.(quiet);
  }

  private fail(): void {
    if (this.ended) return;
    this.end();
    this.events.lost();
  }
}
