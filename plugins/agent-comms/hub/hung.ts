// Notices when link or speech is still running but does nothing any more. It knows no processes and has no
// clock of its own, so that it can be tested without waiting.

/** Speech sends something about every 10 seconds while there is sound it has to work on. */
export const SPEECH_SILENT_MS = 60_000;
/** The link must report a page as gone after 15 seconds. */
export const PAGE_SILENT_MS = 30_000;
/** Between two ticks there is less than a second. If there is more, the Mac was asleep or the hub was stuck. */
const ASLEEP_MS = 10_000;

export interface Seen {
  /** When something last came from speech, its hello included. Nothing: it is not connected. */
  speechAt?: number;
  /** There is sound that speech has not settled. */
  soundWaits: boolean;
  /** When something last came from each page that the link has not reported as gone. */
  pagesAt: number[];
}

export class Hung {
  private tickedAt: number;
  /** Nobody can be blamed for silence before this. */
  private awakeAt: number;
  private waitsSince: number;

  constructor(now: number) {
    this.tickedAt = this.awakeAt = this.waitsSince = now;
  }

  tick(now: number, seen: Seen): { speech: boolean; link: boolean } {
    if (now - this.tickedAt >= ASLEEP_MS) this.awakeAt = now;
    this.tickedAt = now;
    if (!seen.soundWaits) this.waitsSince = now;
    const { speechAt } = seen;
    const silent = (since: number) => now - Math.max(since, this.awakeAt);
    return {
      speech:
        speechAt !== undefined && silent(Math.max(speechAt, this.waitsSince)) >= SPEECH_SILENT_MS,
      link: seen.pagesAt.some((at) => silent(at) >= PAGE_SILENT_MS),
    };
  }
}
