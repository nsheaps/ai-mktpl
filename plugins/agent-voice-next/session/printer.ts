/**
 * Prints for the session. Lines that come within 200 ms are one message for Claude Code (its own words
 * about the tool Monitor). So when several things come at once, those that would make it too long wait for
 * the next message.
 */
import { MAX_MESSAGE, sizeOf } from "./turn.ts";

/** Surely a message of its own after so long, also when the Mac is busy. */
const APART_MS = 1000;

export class Printer {
  private waiting: { lines: string[]; done: () => void }[] = [];
  private used = 0;
  private at = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly write: (text: string) => void = (text) => void process.stdout.write(text),
  ) {}

  /** What is printed now is out at once, in a message of its own. */
  isFree(): boolean {
    return !this.timer && performance.now() - this.at >= APART_MS;
  }

  /** `done`: it is out now. */
  print(lines: string[], done: () => void = () => {}) {
    this.waiting.push({ lines, done });
    if (!this.timer) this.next();
  }

  private next() {
    this.timer = undefined;
    for (let one = this.waiting[0]; one; one = this.waiting[0]) {
      const passed = performance.now() - this.at;
      if (passed >= APART_MS) this.used = 0;
      const size = sizeOf(one.lines);
      if (this.used > 0 && this.used + size > MAX_MESSAGE) {
        this.timer = setTimeout(() => this.next(), APART_MS - passed + 1);
        return;
      }
      this.waiting.shift();
      this.write(one.lines.join("\n") + "\n");
      this.used += size;
      this.at = performance.now();
      one.done();
    }
  }
}
