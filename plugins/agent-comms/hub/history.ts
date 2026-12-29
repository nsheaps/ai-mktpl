// The transcript of one call on disk, and what of it has not been handed over yet.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Frame, MAX_CONTENT, size } from "./frames";
import { LinesFile } from "./lines-file";
import { Outbox } from "./outbox";
import type { Mark } from "./restart";
import type { Unheard } from "./rule";

export interface Entry {
  id: string;
  seq?: number;
  at: number;
  end?: number;
  who: { id: string; name: string; kind: string };
  kind: "words" | "reply";
  text: string;
  /** What is said in place of `text`. Empty: nothing, it is only written. */
  spoken?: string;
  /** The user has typed it. */
  typed?: boolean;
  state?: string;
  heard?: number;
  /** Played to its end, but the page saw a reason why the user may not have heard it. */
  doubt?: string[];
  /** Something was said that could not be understood. The text is empty, and the session is not told. */
  unclear?: boolean;
  /** For the hub alone: the number in the id of an entry that has no `seq`, so that it is not used again. */
  _number?: number;
  /** For the hub alone: the sound these words came from, up to where. */
  _stream?: string;
  _through?: number;
  /** For the hub alone: the session has been told that this reply was not heard, or perhaps not. */
  _told?: boolean;
  /** For the hub alone: recognition had failed for a while when these words were said. */
  _late?: boolean;
  /** For the hub alone: it has said this itself, such as that the session restarts. */
  _byHub?: boolean;
  /** For the hub alone: when this reply began to play. */
  _begunAt?: number;
  /** For the hub alone: no page was there when it was said. */
  _nobody?: boolean;
  /** For the hub alone: it was said while the call was quiet. */
  _quiet?: boolean;
  /** For the hub alone: the key of the `say` it came from, so that sending it again is not a second reply. */
  _key?: string;
}

/** What is in state.json. Others read this file too: see "When a restart has to wait" in the interfaces. */
export interface CallState {
  /** The session that has the call or had it when the hub ended. */
  session?: Entry["who"];
  /** Without a session: since when. */
  nobodySince: number;
  /** When the session has gone without a word. Not set while it is there. */
  leftAt?: number | undefined;
  /** When a session last opened or left the call. The file itself is also written while somebody talks. */
  changedAt?: number;
  /** Nobody may hear anything until the user is back. */
  quiet: boolean;
  /** Since when it is or was quiet. What the user did before says nothing about whether they are back. */
  quietAt?: number;
  /** A session has opened it as a quiet call, so that it becomes quiet again when the user is silent. */
  asked: boolean;
  /** The user has spoken or done something since the call was quiet last. */
  used: boolean;
  /** When they did that last. */
  signAt?: number;
  talking: boolean;
  /** A reply was refused because the user was talking, and none was taken and no words handed over since. */
  refused?: boolean;
  /** The page that is in the call, or was and hasn't hung up since. */
  holder?: string | undefined;
  /** Pages that have lost their place, and why. They come back only after a press there. */
  out?: Record<string, string>;
  /** Words and comments that the session hasn't dealt with. */
  unread: number;
  /** A planned restart of the session, from the moment it may be ended (see restart.ts). */
  restart?: Mark | undefined;
}

/** Two words show that the user has spoken. A single one can be a noise that was taken for a word. */
export const isSpeech = (text: string): boolean =>
  (text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu)?.length ?? 0) >= 2;

/** Words that speech took for an echo of a reply. At most so many wait for the next words. */
const MOST_ECHOES = 50;
/** Single words that may be the user's or only a noise. A noisy room makes one every few seconds. */
const MOST_PERHAPS = 5;
/** After that it can hardly belong to what is said now. */
const PERHAPS_MS = 120_000;

/** A reply in `doubt` of `words`: only its beginning, since the session has written it itself. */
export interface Doubt {
  entry: string;
  why: string[];
  text: string;
}
const DOUBT_CHARACTERS = 80;

/** When a call that is not open was used last. */
export function newestOnDisk(folder: string): number {
  // A call without entries counts too, from when a session opened or left it.
  const file = join(folder, "state.json");
  const [state] = new LinesFile(file).read();
  let at = Number(state?.changedAt ?? 0);
  // Written by a hub that did not know this field yet.
  if (state && state.changedAt === undefined) at = statSync(file).mtimeMs;
  // Nor may a comment or words that nobody has confirmed yet go with an old transcript.
  const waiting = new Outbox(new LinesFile(join(folder, "open.jsonl")));
  waiting.load(new LinesFile(join(folder, "open.jsonl")).read());
  for (const item of waiting.all()) at = Math.max(at, item.at);
  for (const line of new LinesFile(join(folder, "history.jsonl")).read())
    at = Math.max(at, Number(line.end ?? line.at) || 0);
  return at;
}

/** An entry as the page gets it. */
export const open = (entry: Entry): Frame =>
  Object.fromEntries(
    Object.entries(entry).filter(([field, value]) => !field.startsWith("_") && value !== undefined),
  );

const order = (a: Entry, b: Entry) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0);

export class History {
  private entries = new Map<string, Entry>();
  private readonly file: LinesFile;
  private readonly openFile: LinesFile;
  readonly outbox: Outbox;
  /** The number of the last words or comment that the session has confirmed. */
  read = 0;
  readonly state: CallState;
  private readonly stateFile: LinesFile;
  private last = 0;
  private comments = new Map<string, number>();
  private echoes: { text: string; at: number }[] = [];
  private perhaps: { text: string; at: number }[] = [];
  private newsFrom = 0;
  readonly isNew: boolean;

  constructor(folder: string) {
    this.isNew = !existsSync(join(folder, "history.jsonl"));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.file = new LinesFile(join(folder, "history.jsonl"));
    this.openFile = new LinesFile(join(folder, "open.jsonl"));
    this.outbox = new Outbox(this.openFile);
    this.stateFile = new LinesFile(join(folder, "state.json"));
    const [state] = this.stateFile.read();
    this.load();
    // These are on disk before state.json is, so they decide if the hub was killed in between.
    const quietAt = Number(state?.quietAt ?? 0);
    const isBack =
      [...this.comments.values()].some((at) => at >= quietAt) ||
      this.words().some((entry) => entry.typed && entry.at >= quietAt);
    const quiet = state?.quiet === true && !isBack;
    // Recognised words don't end a quiet night, so those of the night say nothing about the user.
    const used =
      !quiet &&
      (state?.used === true || isBack || this.words().some((entry) => isSpeech(entry.text)));
    this.state = {
      session: (state?.session as Entry["who"] | null | undefined) ?? undefined,
      nobodySince: Number(state?.nobodySince ?? 0),
      ...(state?.leftAt === undefined ? {} : { leftAt: Number(state.leftAt) }),
      ...(state?.changedAt === undefined ? {} : { changedAt: Number(state.changedAt) }),
      quiet,
      ...(quietAt ? { quietAt } : {}),
      asked: state?.asked === true || state?.quiet === true,
      used,
      ...(state?.signAt === undefined ? {} : { signAt: Number(state.signAt) }),
      talking: false,
      unread: this.outbox.size,
      ...(state?.refused === true ? { refused: true } : {}),
      ...(typeof state?.holder === "string" ? { holder: state.holder } : {}),
      ...(state?.out ? { out: state.out as Record<string, string> } : {}),
      ...(state?.restart ? { restart: state.restart as unknown as Mark } : {}),
    };
  }

  /** Words that were stored, but the hub was killed before it could note that the session has to get them. */
  notQueued: Entry[] = [];

  private load(): void {
    for (const line of this.file.read()) {
      const entry = line as unknown as Entry;
      if (typeof entry.id !== "string" || typeof entry.at !== "number") continue;
      this.entries.set(entry.id, entry);
      this.last = Math.max(this.last, entry.seq ?? 0, entry._number ?? 0);
    }
    const lines = this.openFile.read();
    this.outbox.load(lines);
    let queued = 0;
    for (const line of lines) {
      if (line.op === "add") {
        queued = Math.max(queued, Number(line.key));
        if ((line.frame as Frame).echo) this.echoes = [];
        if ((line.frame as Frame).perhaps) this.perhaps = [];
        if (typeof line.once === "string") this.comments.set(line.once, Number(line.at));
        const { unheard, doubt } = line.frame as { unheard?: Unheard[]; doubt?: Doubt[] };
        for (const reply of [...(unheard ?? []), ...(doubt ?? [])]) this.markTold(reply.entry);
      }
      if (line.op === "ack") this.read = Math.max(this.read, Number(line.key));
      // A hub before this one wrote no time.
      if (line.op === "echo") this.keepEcho(String(line.text), Number(line.at ?? 0));
      if (line.op === "perhaps") this.keepPerhaps(String(line.text), Number(line.at));
      if (line.op === "comment") this.comments.set(String(line.key), Number(line.at));
      if (line.op === "numbers") {
        queued = Math.max(queued, Number(line.last));
        this.read = Math.max(this.read, Number(line.read));
      }
      const played = line.op === "played" ? this.entries.get(String(line.entry)) : undefined;
      if (played?.state === "playing") played.heard = Number(line.heard);
    }
    this.last = Math.max(this.last, queued);
    this.notQueued.push(...this.words().filter((entry) => (entry.seq ?? 0) > queued));
    // Only leaves out old lines if nothing is left to be queued, else a second crash would hide it.
    if (this.notQueued.length === 0) this.tidy();
  }

  /** What has waited longer for the session isn't handed over any more. The chat itself stays. */
  expire(before: number): void {
    this.newsFrom = before;
    const isNews = ({ at }: { at: number }) => at >= before;
    const old = [
      ...this.outbox.expire(before).map(({ key }) => Number(key)),
      ...this.notQueued.filter((entry) => !isNews(entry)).map(({ seq }) => seq ?? 0),
    ];
    // Else a reply of the session that comes back would wait for it to read them.
    this.read = Math.max(this.read, ...old);
    this.notQueued = this.notQueued.filter(isNews);
    this.perhaps = this.perhaps.filter(isNews);
    this.echoes = this.echoes.filter(isNews);
  }

  /** Leaves out what newer lines have replaced. */
  tidy(): void {
    this.file.replace([...this.entries.values()] as unknown as Frame[]);
    this.openFile.replace([
      { op: "numbers", last: this.last, read: this.read },
      ...[...this.comments].map(([key, at]) => ({ op: "comment", key, at })),
      // The order counts: words with echoes in them empty the list when the file is read.
      ...this.outbox.lines(),
      ...this.echoes.map((one) => ({ op: "echo", ...one })),
      ...this.perhaps.map((one) => ({ op: "perhaps", ...one })),
    ]);
  }

  setSession(session: Entry["who"] | undefined, now: number, nobodySince = 0): void {
    this.setState({ session, nobodySince, leftAt: undefined, changedAt: now }, now);
  }

  /** Replaces the file as a whole, so that nobody reads half of it. */
  setState(changed: Partial<CallState>, now: number): void {
    Object.assign(this.state, changed);
    this.stateFile.replace([{ v: 1, ...this.state, session: this.state.session ?? null, at: now }]);
  }

  addEcho(text: string, at: number): void {
    this.openFile.add({ op: "echo", text, at });
    this.keepEcho(text, at);
  }

  private keepEcho(text: string, at: number): void {
    this.echoes = [...this.echoes, { text, at }].slice(-MOST_ECHOES);
  }

  /** For the next words. They are gone from the disk once those words are on it. */
  takeEchoes(): string[] {
    const taken = this.echoes.map(({ text }) => text);
    this.echoes = [];
    return taken;
  }

  /** Not certain enough to count as said. */
  addPerhaps(text: string, at: number): void {
    this.openFile.add({ op: "perhaps", text, at });
    this.keepPerhaps(text, at);
  }

  private keepPerhaps(text: string, at: number): void {
    this.perhaps = [...this.perhaps, { text, at }].slice(-MOST_PERHAPS);
  }

  /** For the next words with text, like the echoes. */
  takePerhaps(now: number): string[] {
    const taken = this.perhaps.filter(({ at }) => now - at < PERHAPS_MS).map(({ text }) => text);
    this.perhaps = [];
    return taken;
  }

  private markTold(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry._told = true;
  }

  number(): number {
    this.last += 1;
    return this.last;
  }

  get(id: string): Entry | undefined {
    return this.entries.get(id);
  }

  /** Written to disk before it returns. */
  put(...entries: Entry[]): void {
    this.file.add(...(entries as unknown as Frame[]));
    for (const entry of entries) this.entries.set(entry.id, entry);
  }

  /** How far a reply has come. Its state follows when it ends; this is for the case that the hub is killed. */
  played(entry: string, heard: number): void {
    this.openFile.add({ op: "played", entry, heard });
  }

  /** The replies that the user may not have heard and that the session doesn't know of, oldest first. */
  doubts(): Doubt[] {
    return this.sorted()
      .filter((e) => e.kind === "reply" && e.state === "heard" && e.doubt && !e._told)
      .filter((e) => e.at >= this.newsFrom)
      .map((e) => ({
        entry: e.id,
        why: e.doubt as string[],
        text: [...(e.spoken ?? e.text)].slice(0, DOUBT_CHARACTERS).join(""),
      }));
  }

  told(replies: { entry: string }[]): void {
    for (const { entry: id } of replies) {
      const entry = this.entries.get(id);
      if (entry) this.put({ ...entry, _told: true });
    }
  }

  confirm(seq: number): boolean {
    if (!this.outbox.confirm(String(seq))) return false;
    this.read = Math.max(this.read, seq);
    return true;
  }

  /** The newest entries before the one named, as many as fit in a frame. `keptFrom`: these words are left out. */
  portion(
    before: string | undefined,
    limit: number,
    keptFrom = Number.POSITIVE_INFINITY,
    isForSession = false,
  ): Frame {
    const sorted = this.sorted().filter((e) => e.kind !== "words" || (e.seq ?? 0) < keptFrom);
    const end = before === undefined ? sorted.length : sorted.findIndex((e) => e.id === before);
    const found: Frame[] = [];
    let bytes = 0;
    let from = Math.max(end, 0);
    while (from > 0 && found.length < limit) {
      const kept = sorted[from - 1] as Entry;
      // Only the session has to know it: it could take an old "yes" for a new one.
      const entry = { ...open(kept), ...(isForSession && kept._late ? { late: true } : {}) };
      bytes += size(entry) + 1;
      if (bytes > MAX_CONTENT && found.length > 0) break;
      found.unshift(entry);
      from -= 1;
    }
    return { entries: found, ...(found[0] ? { before: found[0].id } : {}), more: from > 0 };
  }

  sorted(): Entry[] {
    return [...this.entries.values()].sort(order);
  }

  withKey(key: string): Entry | undefined {
    return [...this.entries.values()].find((entry) => entry._key === key);
  }

  words(): Entry[] {
    return this.sorted().filter((e) => e.kind === "words" && e.seq !== undefined);
  }

  /**
   * Whether a reply has begun to play since then, or one was only written. One that never began doesn't count: the
   * session gets it as not heard, with the words. Nor does what the hub says itself, since it asks nothing.
   */
  repliedSince(at: number): boolean {
    return [...this.entries.values()].some(
      (e) =>
        e.kind === "reply" &&
        !e._byHub &&
        ((e._begunAt ?? 0) > at || (e.state === "shown" && e.at > at)),
    );
  }

  /** How far a stream of sound is settled, as far as words of it are stored. */
  through(stream: string): number {
    let through = -1;
    for (const e of this.entries.values())
      if (e._stream === stream) through = Math.max(through, e._through ?? -1);
    return through;
  }

  /** The same comment sent twice counts once, also after a restart of the hub. */
  hasComment(key: string): boolean {
    return this.comments.has(key);
  }

  addComment(key: string, seq: number, at: number, frame: Frame): void {
    this.outbox.add(String(seq), at, frame, undefined, key);
    this.comments.set(key, at);
  }

  /**
   * After a restart: no reply is played that was waiting or playing before, since its sound is gone.
   * Returns every reply that was not heard and that the session has not been told about.
   */
  recover(before = 0): Unheard[] {
    const found: Unheard[] = [];
    for (const entry of this.sorted()) {
      if (entry.kind !== "reply" || entry.seq === undefined) continue;
      if (entry.state === "playing") this.put({ ...entry, state: "cut", heard: entry.heard ?? 0 });
      if (entry.state === "waiting") this.put({ ...entry, state: "withdrawn", heard: 0 });
      if (entry._told || entry.at < before) continue;
      const { state, heard } = this.entries.get(entry.id) as Entry;
      if (state === "cut" || state === "withdrawn")
        found.push({ entry: entry.id, text: entry.spoken ?? entry.text, heard: heard ?? 0, state });
    }
    return found;
  }
}
