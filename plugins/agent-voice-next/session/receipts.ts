/**
 * Decides when words count as read by the session, so that the hub may forget them. "Read" means dealt
 * with: a planned restart waits for it, and what isn't read is given again after a restart.
 *
 * Printing is not enough: while the session is busy, Claude Code only queues the line, and a session
 * that is killed then never sees it (tried with 2.1.358). An answer alone isn't enough either, since the
 * work it announces may still go on. So words count as read when
 * - the session has answered with a number it was given, the words' own or a later one, and the turn has
 *   ended after that; words that come in the middle of a turn are dealt with in the same one, or
 * - a turn that began after they were printed has ended, or
 * - two turns have ended since: a line that missed the first is read in the second.
 *
 * Long words are printed only in part. Instead of the answer, the whole text has to be looked up.
 *
 * Numbers begin anew in each call, so a call and a number belong together.
 */
export type Receipt = { call: string; seq: number };
type Event = { ev: string; at?: number; seq?: number; call?: string; again?: boolean };

const key = (r: Receipt) => `${r.call}#${r.seq}`;

export class Receipts {
  private readonly open = new Map<
    string,
    Receipt & { at: number; prompt: boolean; stops: number; partly: boolean; answered: boolean }
  >();
  private readonly done = new Set<string>();

  printed(r: Receipt, at = Date.now(), partly = false) {
    // An answer to a refusal, which shows them too, may have come before they were printed.
    const answered = this.open.get(key(r))?.answered ?? false;
    this.open.set(key(r), { ...r, at, prompt: false, stops: 0, partly, answered });
  }

  /** `new`: never printed here. `open`: printed, not read yet. `done`: read. */
  status(r: Receipt): "new" | "open" | "done" {
    return this.done.has(key(r)) ? "done" : this.open.has(key(r)) ? "open" : "new";
  }

  /** Takes one event of the session and returns what counts as read now. */
  event(ev: Event): Receipt[] {
    const read: Receipt[] = [];
    // A number that was never printed proves nothing.
    const given = { call: ev.call ?? "", seq: Number(ev.seq) };
    const answers = ev.ev === "read" && this.status(given) !== "new";
    const ends = ev.ev === "stop" && !ev.again;
    for (const w of this.open.values()) {
      if (ev.ev === "whole" && w.call === given.call && w.seq === given.seq) {
        w.partly = false;
        w.answered = true;
        continue;
      }
      if (w.partly) continue;
      if (answers && w.call === given.call && w.seq <= given.seq) w.answered = true;
      // Events are read a moment after they happened, so only their time tells the order.
      const later = Number(ev.at) > w.at;
      if (later && ev.ev === "prompt") w.prompt = true;
      // `again`: another plugin's Stop hook had sent the session back to work; still the same turn.
      if (later && ends) w.stops++;
      // Only the end of a turn counts, never the beginning of the next one: that one may be ended early.
      if (ends && w.stops > 0 && (w.stops > 1 || w.prompt || w.answered)) {
        read.push({ call: w.call, seq: w.seq });
      }
    }
    for (const r of read) {
      this.open.delete(key(r));
      this.done.add(key(r));
    }
    return read;
  }
}
