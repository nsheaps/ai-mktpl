// What the log says about offers. A page that never gets in tries all night, so only the first ones
// are written in full, and then one line a minute with the counts.
import type { Log } from "./log";

const FULL = 30;
const WINDOW_MS = 10 * 60 * 1000;
const SUM_MS = 60_000;

export class OffersLog {
  private from = 0;
  private written = 0;
  private counts: Record<string, number> = {};
  private pages = new Set<string>();
  private readonly refusals = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly log: Log,
    private readonly sumMs = SUM_MS,
  ) {}

  /** A step of an offer. `why` is a fixed word; the page only counts and is never written. */
  step(what: string, page: string, detail: Record<string, string | number>): void {
    if (Date.now() - this.from > WINDOW_MS) {
      this.from = Date.now();
      this.written = 0;
    }
    if (++this.written <= FULL) this.log(what, detail);
    else this.count(what, page, detail.why);
  }

  /** Refusals never take the place of the others: anybody can cause them by sending a recorded
   *  offer again. The first of each reason is written, the others are counted. */
  refused(why: string, page: string): void {
    const seen = this.refusals.get(why) ?? -Infinity;
    if (Date.now() - seen <= WINDOW_MS) return this.count("offer refused", page, why);
    this.refusals.set(why, Date.now());
    this.log("offer refused", { why });
  }

  private count(what: string, page: string, why?: string | number): void {
    const key = why === undefined ? what : `${what}: ${why}`;
    this.counts[key] = (this.counts[key] ?? 0) + 1;
    this.pages.add(page);
    this.timer ??= setTimeout(() => this.sum(), this.sumMs);
    this.timer.unref?.();
  }

  /** Writes what has been counted. Called at the end too. */
  sum(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pages.size === 0) return;
    this.log("more offers", { pages: this.pages.size, ...this.counts });
    this.counts = {};
    this.pages.clear();
  }
}
