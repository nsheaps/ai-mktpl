/** The frames this part sends and gets. */

export const RATE = 16_000;
export const FRAME_MS = 100;
export const FRAME_BYTES = 3_200;
export const MAX_LINE = 1024 * 1024;

export type Frame = { v: 1; type: string; [field: string]: unknown };
export type Send = (frame: { type: string; [field: string]: unknown }) => void;

export type Audio = { stream: string; n: number; at: number; pcm: Int16Array };

export class BadFrame extends Error {
  constructor(
    readonly code: "bad-frame" | "version" | "too-large",
    text: string,
    readonly re?: string,
  ) {
    super(text);
  }
}

/** One line of the socket to a frame. Unknown types are left to the caller, which ignores them. */
export function parseFrame(line: string): Frame {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new BadFrame("bad-frame", "Not JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new BadFrame("bad-frame", "Not an object.");
  const frame = value as Record<string, unknown>;
  const re = typeof frame.id === "string" ? frame.id : undefined;
  if (frame.v !== 1) throw new BadFrame("version", "Speech speaks format 1.", re);
  if (typeof frame.type !== "string") throw new BadFrame("bad-frame", "type is missing.", re);
  return frame as Frame;
}

/** Splits a byte stream into lines. Bytes, not text: a chunk may end inside a character. */
export class Lines {
  private parts: Buffer[] = [];
  private size = 0;

  push(chunk: Buffer): string[] {
    const lines: string[] = [];
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      this.add(chunk.subarray(from, at));
      lines.push(Buffer.concat(this.parts).toString("utf8"));
      this.parts = [];
      this.size = 0;
      from = at + 1;
    }
    this.add(chunk.subarray(from));
    return lines.filter((line) => line.trim() !== "");
  }

  private add(part: Buffer) {
    this.size += part.length;
    if (this.size > MAX_LINE) throw new BadFrame("too-large", "A frame is over 1 MiB.");
    if (part.length > 0) this.parts.push(part);
  }
}

export function text(frame: Frame, field: string): string {
  const value = frame[field];
  if (typeof value !== "string") throw new BadFrame("bad-frame", `${field} is missing or no text.`);
  return value;
}

export function whole(frame: Frame, field: string): number {
  const value = frame[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new BadFrame("bad-frame", `${field} is missing or no whole number.`);
  return value;
}

export function audio(frame: Frame): Audio {
  const bytes = Buffer.from(text(frame, "pcm"), "base64");
  if (bytes.length === 0 || bytes.length % 2 !== 0 || bytes.length > FRAME_BYTES)
    throw new BadFrame("bad-frame", "pcm is not up to 100 ms of 16-bit sound.");
  return {
    stream: text(frame, "stream"),
    n: whole(frame, "n"),
    at: whole(frame, "at"),
    pcm: samples(bytes),
  };
}

/** A copy, so that it is aligned and doesn't keep a larger buffer alive. */
export function samples(bytes: Buffer): Int16Array {
  const copy = new Uint8Array(bytes.length & ~1);
  copy.set(bytes.subarray(0, copy.length));
  return new Int16Array(copy.buffer);
}

export function bytes(pcm: Int16Array): Buffer {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
}

export function join(parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export const msOf = (pcm: Int16Array) => (pcm.length * 1000) / RATE;
