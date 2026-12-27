// Rates and how much the delay varies, from the numbers that the link gives once a second.

import type { LinkNumbers } from "../../link/browser/numbers.ts";
import type { Measured } from "./debug-facts.ts";

const DELAYS = 10;

export class Measure {
  private before?: LinkNumbers & { at: number };
  private delays: number[] = [];

  take(now: LinkNumbers | undefined, at: number): Measured | undefined {
    const { before } = this;
    this.before = now && { ...now, at };
    // Without a connection, or with a new one, it all begins again.
    const same = now && before && now.sent >= before.sent && now.received >= before.received;
    if (!same) this.delays = [];
    if (!now) return undefined;
    const isNew = !same || now.measured !== before.measured;
    if (isNew && now.delayMs !== undefined)
      this.delays = [...this.delays, now.delayMs].slice(-DELAYS);
    const seconds = same ? (at - before.at) / 1000 : 0;
    const rate = (bytes: number) => (bytes * 8) / 1000 / seconds;
    return {
      ...now,
      variesMs: this.varies(),
      ...(same && seconds > 0
        ? {
            sentRate: rate(now.sent - before.sent),
            receivedRate: rate(now.received - before.received),
          }
        : {}),
    };
  }

  private varies(): number | undefined {
    const steps = this.delays.slice(1).map((delay, i) => Math.abs(delay - this.delays[i]!));
    if (steps.length < 2) return undefined;
    return steps.reduce((sum, step) => sum + step, 0) / steps.length;
  }
}
