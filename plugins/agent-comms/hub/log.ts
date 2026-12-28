// The hub's log: times, sizes, states and codes of errors. Never words, never a code, never a title.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const KEEP_LOG_MS = 7 * 24 * 60 * 60 * 1000;

export type LogFields = Record<string, string | number | boolean | undefined>;

/** A fault that comes with every frame or every tick is written once in this time, with a count. */
const SAME_FAULT_MS = 60_000;
/** Of each event that somebody outside can bring about with ever new fields, so many lines a minute. */
const MOST_FROM_OUTSIDE = 20;

export class Log {
  private faults = new Map<string, { at: number; more: number }>();
  private outside = new Map<string, { at: number; lines: number; left: number }>();

  constructor(
    private readonly file: string,
    private readonly now: () => number,
  ) {}

  write(event: string, fields: LogFields = {}): void {
    try {
      appendFileSync(this.file, `${JSON.stringify({ at: this.now(), event, ...fields })}\n`, {
        mode: 0o600,
      });
    } catch {
      // A log that can't be written must not end a call.
    }
  }

  /** For what can happen many times in a second, so that a night of it does not fill the disk. */
  fault(event: string, fields: LogFields = {}): void {
    const key = JSON.stringify([event, fields]);
    const known = this.faults.get(key);
    if (known && this.now() - known.at < SAME_FAULT_MS) {
      known.more += 1;
      return;
    }
    this.faults.set(key, { at: this.now(), more: 0 });
    this.write(event, { ...fields, ...(known?.more ? { more: known.more } : {}) });
  }

  /** As `fault`, for fields that a page can choose freely. `left`: so many others were left out before it. */
  fromOutside(event: string, fields: LogFields): void {
    const now = this.now();
    let minute = this.outside.get(event);
    if (!minute || now - minute.at >= SAME_FAULT_MS)
      this.outside.set(event, (minute = { at: now, lines: 0, left: minute?.left ?? 0 }));
    const known = this.faults.get(JSON.stringify([event, fields]));
    if (!known || now - known.at >= SAME_FAULT_MS) {
      if (minute.lines >= MOST_FROM_OUTSIDE) return void minute.left++;
      minute.lines++;
      if (minute.left) this.write(`${event}.more`, { left: minute.left });
      minute.left = 0;
    }
    this.fault(event, fields);
  }

  /** Removes lines that are older than seven days. */
  clean(): void {
    for (const [key, { at }] of this.faults)
      if (this.now() - at >= SAME_FAULT_MS) this.faults.delete(key);
    if (!existsSync(this.file)) return;
    const lines = readFileSync(this.file, "utf8").split("\n").filter(Boolean);
    const kept = lines.filter((line) => {
      try {
        return JSON.parse(line).at > this.now() - KEEP_LOG_MS;
      } catch {
        return false;
      }
    });
    if (kept.length === lines.length) return;
    writeFileSync(`${this.file}.new`, kept.map((line) => `${line}\n`).join(""), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }
}
