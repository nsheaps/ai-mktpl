// Frames on the socket: one JSON object per line.

export const MAX_FRAME = 1024 * 1024;
/** What several entries or texts together may take in one frame, so that the rest of the frame fits as well. */
export const MAX_CONTENT = 900 * 1024;
/** An entry of the history, so that one always fits into a portion. */
export const MAX_ENTRY = 700 * 1024;

export type Frame = { [field: string]: unknown };

export type ErrorCode =
  | "version"
  | "bad-frame"
  | "no-call"
  | "no-link"
  | "no-page"
  | "other-call"
  | "busy"
  | "stale"
  | "too-large"
  | "gone"
  | "unknown";

/** A refusal that goes back to the sender as `error`. */
export class Refusal extends Error {
  constructor(
    readonly code: ErrorCode,
    text: string,
    readonly fields: Frame = {},
  ) {
    super(text);
  }
}

export const encode = (frame: Frame): string => `${JSON.stringify({ v: 1, ...frame })}\n`;

export const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "");

/** Cuts a stream of bytes into lines. A line over the limit is reported once and skipped to its end. */
export class Lines {
  private parts: Buffer[] = [];
  private length = 0;
  private skipping = false;

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly onTooLarge: () => void,
  ) {}

  push(chunk: Buffer): void {
    let from = 0;
    for (let end = chunk.indexOf(10, from); end !== -1; end = chunk.indexOf(10, from)) {
      this.add(chunk.subarray(from, end));
      if (!this.skipping && this.length > 0)
        this.onLine(Buffer.concat(this.parts).toString("utf8"));
      this.reset();
      this.skipping = false;
      from = end + 1;
    }
    this.add(chunk.subarray(from));
  }

  private add(part: Buffer): void {
    if (this.skipping || part.length === 0) return;
    this.length += part.length;
    if (this.length > MAX_FRAME) {
      this.skipping = true;
      this.reset();
      this.onTooLarge();
      return;
    }
    // A copy, because the runtime may use the chunk's memory again.
    this.parts.push(Buffer.from(part));
  }

  private reset(): void {
    this.parts = [];
    this.length = 0;
  }
}

export const isObject = (value: unknown): value is Frame =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const wrong = (field: string, wanted: string) =>
  new Refusal("bad-frame", `The field "${field}" must be ${wanted}.`);

export function text(frame: Frame, field: string): string {
  const value = frame[field];
  if (typeof value !== "string") throw wrong(field, "text");
  return value;
}

/** A name or id: not empty and not long. */
export function name(frame: Frame, field: string): string {
  const value = text(frame, field);
  if (value.length === 0 || value.length > 500) throw wrong(field, "1 to 500 characters long");
  return value;
}

export function optionalText(frame: Frame, field: string): string | undefined {
  return frame[field] === undefined ? undefined : text(frame, field);
}

export function whole(frame: Frame, field: string): number {
  const value = frame[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw wrong(field, "a whole number");
  return value;
}

export function list(frame: Frame, field: string, most: number): Frame[] {
  const value = frame[field];
  if (!Array.isArray(value) || !value.every(isObject)) throw wrong(field, "a list of objects");
  if (value.length > most)
    throw new Refusal("too-large", `The field "${field}" may have at most ${most} items.`);
  return value;
}
