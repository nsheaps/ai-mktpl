// The entries of a conversation: each once, sorted by time.

import type { Entry } from "./frames.ts";

/** A reply can be out of date when it comes: the words that make it so were said shortly before. */
const BEFORE_MS = 3_000;

const order = (a: Entry, b: Entry) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0);

export class Transcript {
  private byId = new Map<string, Entry>();
  /** The user's choice: also spoken replies that were never heard. */
  withUnheard = false;
  /** Withdrawn because the user went on talking. Only these are hidden: one that nobody could hear, in
   *  a quiet night for example or because the session ended, must be found later. */
  readonly unheard = new Set<string>();
  /** When the user last said, typed or pressed something that a reply gives way to. */
  userAt = -Infinity;
  /** When this page first saw a reply that waits. */
  private came = new Map<string, number>();

  /** An entry with a known id replaces the one before. Things that are no entry are left out.
   *  `all`: also a reply that isn't said. `old`: it didn't happen just now. */
  add(entries: unknown, { all = false, old = false } = {}): void {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!isEntry(entry)) continue;
      if (entry.state === "waiting" && !this.came.has(entry.id))
        this.came.set(entry.id, Date.now());
      const missed = entry.state === "withdrawn" && !this.wasTalkedOver(entry.id, old);
      const seen = all || missed || !isUnheard(entry) || this.byId.get(entry.id)?.seen;
      if (seen) this.unheard.delete(entry.id);
      else if (entry.state === "withdrawn") this.unheard.add(entry.id);
      this.byId.set(entry.id, seen ? { ...entry, seen: true } : entry);
    }
  }

  private wasTalkedOver(id: string, old: boolean): boolean {
    if (old || this.unheard.has(id)) return this.unheard.has(id);
    return this.userAt >= (this.came.get(id) ?? Date.now()) - BEFORE_MS;
  }

  /** What the chat shows: a spoken reply only from its first sound on. */
  shown(): Entry[] {
    return this.sorted().filter((entry) => this.withUnheard || entry.seen || !isUnheard(entry));
  }

  /** Nothing can be heard now, so replies that wait are there to read. Whether there were any. */
  showWaiting(): boolean {
    let any = false;
    for (const [id, entry] of this.byId) {
      if (entry.seen || entry.state !== "waiting") continue;
      this.byId.set(id, { ...entry, seen: true });
      any = true;
    }
    return any;
  }

  sorted(): Entry[] {
    return [...this.byId.values()].sort(order);
  }

  get isEmpty(): boolean {
    return this.shown().length === 0;
  }

  /** The user has hung up. What was still being said, or not said yet, isn't any more. */
  ended(): void {
    for (const [id, entry] of this.byId) {
      if (entry.state === "waiting")
        this.byId.set(id, { ...entry, state: "withdrawn", seen: true });
      if (entry.state === "playing") this.byId.set(id, { ...entry, state: undefined });
    }
  }

  clear(): void {
    this.byId.clear();
    this.unheard.clear();
    this.came.clear();
  }

  /** The newest entries that fit into `most` characters, for keeping them in the tab. */
  packed(call: string, most: number): string {
    const kept: string[] = [];
    let size = call.length + 32;
    for (const entry of this.sorted().reverse()) {
      const text = JSON.stringify(entry);
      size += text.length + 1;
      if (size > most) break;
      kept.push(text);
    }
    return `{"call":${JSON.stringify(call)},"entries":[${kept.reverse().join(",")}]}`;
  }
}

/** Not begun, or withdrawn before it began. One that is only written has nothing to be heard. */
const isUnheard = ({ kind, spoken, state }: Entry) =>
  kind === "reply" && spoken !== "" && (state === "waiting" || state === "withdrawn");

function isEntry(value: unknown): value is Entry {
  const entry = value as Entry | null;
  return (
    typeof entry?.id === "string" &&
    Math.abs(entry.at) <= 8.64e15 && // The last moment a date can hold.
    typeof entry.at === "number" &&
    typeof entry.text === "string" &&
    typeof entry.who?.name === "string" &&
    (entry.kind === "words" || entry.kind === "reply")
  );
}
