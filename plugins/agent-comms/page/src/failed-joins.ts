// Why the page didn't get into the call, for the debug window and for the hub. A page that isn't
// connected can't be asked, so it keeps this on the device and sends it with the next join that
// works. Fixed words only, letters and
// hyphens: no code, no name, no address, nothing that came from outside.

import { loadTries, saveTries } from "./storage.ts";
import { VERSION } from "./version.ts";

const STAGES = ["meeting", "looking", "connecting", "asking"] as const;
const REASONS = [
  "no-meeting-point",
  "nobody-answered",
  "no-direct-way",
  "refused-version",
  "refused-clock",
  "refused",
  "no-answer",
  "taken",
  "put-out",
  "no-session",
  "turned-down",
] as const;
export type Stage = (typeof STAGES)[number];
export type Reason = (typeof REASONS)[number];
export type FailedJoin = { at: number; stage: Stage; reason: Reason; version: string };

const MOST = 20;
const isVersion = (text: unknown) => typeof text === "string" && /^\d+\.\d+\.\d+$/.test(text);

export class FailedJoins {
  /** Of this load of the page, for the debug window, with how often in a row. */
  readonly shown: (FailedJoin & { times: number })[] = [];
  private kept: FailedJoin[];

  constructor() {
    const saved = loadTries();
    this.kept = (Array.isArray(saved) ? saved : [])
      .filter(
        (one) =>
          Number.isFinite(one?.at) &&
          STAGES.includes(one.stage) &&
          REASONS.includes(one.reason) &&
          isVersion(one.version),
      )
      .map(({ at, stage, reason, version }) => ({ at, stage, reason, version }))
      .slice(-MOST);
  }

  /** The same again only counts: asking every few seconds would push out all the rest. */
  add(stage: Stage, reason: Reason): void {
    const at = Date.now();
    const one = { at, stage, reason, version: VERSION };
    const isSame = (last?: FailedJoin) => last?.stage === stage && last.reason === reason;
    const last = this.shown.at(-1);
    if (last && isSame(last)) {
      last.at = at;
      last.times++;
    } else this.shown.push({ ...one, times: 1 });
    if (this.shown.length > MOST) this.shown.shift();
    // Those the hub has are gone from here, so the same again is news to it.
    if (isSame(this.kept.at(-1))) return;
    this.kept = [...this.kept, one].slice(-MOST);
    saveTries(this.kept);
  }

  /** For `page.join`. */
  get tries(): FailedJoin[] {
    return this.kept;
  }

  /** The hub has these. What came after the request goes with the next one. */
  sent(those: FailedJoin[]): void {
    this.kept = this.kept.filter((one) => !those.includes(one));
    saveTries(this.kept);
  }
}
