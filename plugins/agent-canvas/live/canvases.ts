// Several canvases: the last state of each one stays on this Mac, in a file that only this user can read, so
// that everybody with the page can go back to it. Nothing is ever deleted by itself.
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { save } from "./keys.ts";
import { type Review, toReview } from "./review.ts";

export type Named = { id: string; name: string };
/** `changed`: when it last was. Missing for the one that is shown now. */
export type Name = Named & { changed?: number };
export type Names = { live: string; list: Name[]; more: number };
export type KeptCanvas = Named & { changed: number; review: Review; files: [string, string][] };

/** Also the name of its file, so nothing that could lead elsewhere. */
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BROKEN = ".json.broken-";
/** More than these aren't listed; how many there are is said. */
const LISTED = 50;
/** What changes all the time is written only now and then, and at the end. */
const SAVE_MS = 30_000;

/** Undefined if the data don't name one, and then nothing is kept. */
export function namedOf(value: unknown): Named | undefined {
  if (value === undefined || value === null) return undefined;
  const { id, name } = value as Record<string, unknown>;
  if (typeof id !== "string" || !ID.test(id))
    throw new Error("a canvas's id has only a-z, 0-9 and -, at most 40");
  if (typeof name !== "string" || !name.trim() || name.length > 80)
    throw new Error("a canvas's name has 1 to 80 characters");
  return { id, name: name.trim() };
}

/** What would be wrong later: who is working just now, and what is about to happen. */
const atRest = (review: Review): Review => ({
  ...review,
  ...{ menu: null, countdown: null, left: "", next: "", helpers: [], state: "idle" },
});

export class Canvases {
  private readonly known = new Map<string, { name: string; changed: number }>();
  /** Those that the present link may open. A new link begins with none, however it was made. */
  private readonly listed = new Set<string>();
  /** Those of them that are in the file, so that they are still listed after a new start. */
  private readonly written = new Set<string>();
  /** The one that the command shows. */
  private now: KeptCanvas | undefined;
  /** What isn't on the disk yet; also an earlier one, if the disk didn't take it. */
  private readonly unsaved = new Map<string, KeptCanvas>();
  private readonly failed = new Set<string>();
  private savedAt = 0;
  private turn: Promise<void> = Promise.resolve();
  /** An older one that the agent has opened for everybody, in place of what the command prints. It ends
   *  once the command goes on to another canvas, also if that's this one. */
  opened: KeptCanvas | undefined;

  private constructor(
    private readonly state: string,
    private readonly folder: string,
    /** Stands for the link's code. */
    private readonly link: string,
    private readonly say: (text: string) => void,
    private readonly clock: () => number,
  ) {}

  static async open(
    state: string,
    code: string,
    say: (text: string) => void = () => {},
    clock: () => number = Date.now,
  ): Promise<Canvases> {
    const link = new Bun.CryptoHasher("sha256").update(code).digest("hex");
    const all = new Canvases(state, join(state, "canvases"), link, say, clock);
    await mkdir(all.folder, { recursive: true, mode: 0o700 });
    for (const file of await readdir(all.folder)) {
      const id = file.replace(/\.json$/, "");
      if (id === file || !ID.test(id)) continue;
      const kept = await all.read(id);
      if (kept) all.known.set(id, { name: kept.name, changed: kept.changed });
    }
    // Missing, broken or from another link: nothing is listed.
    const before = await Bun.file(join(state, "listed.json"))
      .json()
      .catch(() => undefined);
    if (before?.link === link && Array.isArray(before.ids))
      for (const id of before.ids) {
        all.listed.add(id);
        all.written.add(id);
      }
    return all;
  }

  /** What the command shows now. Another `id` than before: the one before is kept as it was. */
  async set(
    named: Named | undefined,
    review: Review,
    files: ReadonlyMap<string, string>,
  ): Promise<void> {
    if (this.now?.id !== named?.id) {
      this.opened = undefined;
      await this.save();
    }
    if (!named) return void (this.now = undefined);
    // After a new start, what was kept tells whether anything has changed since.
    const before = this.now?.id === named.id ? this.now : await this.get(named.id);
    const rest = atRest(review);
    const same = before?.name === named.name && Bun.deepEquals(before.review, rest);
    if (same) this.now = before;
    else {
      const used = new Set(rest.pictures?.items.map((one) => one.file));
      this.now = {
        ...named,
        ...{ changed: this.clock(), review: rest },
        files: [...files].filter(([file]) => used.has(file)),
      };
      this.known.set(named.id, { name: named.name, changed: this.now.changed });
      this.unsaved.set(named.id, this.now);
    }
    // Listed only now: from before a new link there may be an older state with the same id.
    const first = !this.listed.has(named.id);
    this.listed.add(named.id);
    if (first || this.clock() - this.savedAt >= SAVE_MS) await this.save();
  }

  /** What isn't on the disk yet goes there. One after the other, because a command may save, too. */
  save(): Promise<void> {
    this.turn = this.turn.then(() => this.saveAll());
    return this.turn;
  }

  private async saveAll(): Promise<void> {
    if (this.unsaved.size > 0) this.savedAt = this.clock();
    for (const [id, kept] of this.unsaved)
      try {
        await save(this.file(id), JSON.stringify(kept));
        // A newer one may have come in the meantime.
        if (this.unsaved.get(id) === kept) this.unsaved.delete(id);
        this.failed.delete(id);
      } catch {
        if (!this.failed.has(id))
          this.say(`problem: the canvas "${id}" can't be kept on this Mac; it's tried again`);
        this.failed.add(id);
      }
    await this.writeList();
  }

  /** Never an id whose newest state isn't on the disk yet, unless it was in the file already. If this
   *  fails, one is missing from the list after a new start, and nothing worse. */
  private async writeList(): Promise<void> {
    const ids = [...this.listed].filter((id) => this.written.has(id) || !this.unsaved.has(id));
    const same = ids.length === this.written.size && ids.every((id) => this.written.has(id));
    if (same) return;
    try {
      await save(join(this.state, "listed.json"), JSON.stringify({ link: this.link, ids }));
      this.written.clear();
      for (const id of ids) this.written.add(id);
    } catch {
      // It's tried again with the next change.
    }
  }

  /** For the page: the one that is shown now first, then the last changed ones. */
  names(): Names {
    const live = this.opened?.id ?? this.now?.id ?? "";
    const all = this.sorted().filter(([id]) => this.listed.has(id));
    const [first, others] = [
      all.filter(([id]) => id === live).map(([id, { name }]): Name => ({ id, name })),
      all.filter(([id]) => id !== live).map(([id, one]): Name => ({ id, ...one })),
    ];
    const list = [...first, ...others];
    return { live, list: list.slice(0, LISTED), more: Math.max(0, list.length - LISTED) };
  }

  /** For a page: only one that is in the list can be had. */
  async take(id: string): Promise<KeptCanvas | undefined> {
    return this.listed.has(id) ? this.get(id) : undefined;
  }

  private async get(id: string): Promise<KeptCanvas | undefined> {
    if (!this.known.has(id)) return undefined;
    if (this.now?.id === id) return this.now;
    return this.unsaved.get(id) ?? this.read(id);
  }

  private sorted() {
    return [...this.known].sort(([, a], [, b]) => b.changed - a.changed);
  }

  /** From now on everybody with the present link can open it. */
  private async offer(id: string): Promise<void> {
    this.listed.add(id);
    await this.save();
  }

  /** `list`, `open <id>`, `close`, `add <id>`, `forget <id>`. Returns what to say. */
  async command(text: string): Promise<string> {
    const [what = "", id = "", ...rest] = text.trim().split(/\s+/);
    const none = "There is no such command for the canvases. Nothing was done.";
    if (rest.length > 0 || (id && !["open", "add", "forget"].includes(what))) return none;
    if (what === "list") {
      const line = ([one, { name, changed }]: [string, { name: string; changed: number }]) =>
        `${one}  ${new Date(changed).toLocaleString("en-US")}  ${name}${this.listed.has(one) ? "" : "  (not in the page's list)"}`;
      const broken = (await this.files()).filter((one) => one.includes(BROKEN));
      const lines = [...this.sorted().map(line), ...broken.map((one) => `can't be read: ${one}`)];
      return lines.join("\n") || "No canvas is kept.";
    }
    if (what === "close") {
      this.opened = undefined;
      return "The page shows what the command prints again.";
    }
    if (!["open", "add", "forget"].includes(what)) return none;
    if (what === "forget") {
      // Not while something is being saved. Whatever comes of it, saving goes on afterwards.
      const done = this.turn.then(() => this.forget(id));
      this.turn = done.then(
        () => {},
        () => {},
      );
      return done.catch(() => "This canvas couldn't be deleted. It's still there.");
    }
    if (!this.known.has(id)) return "There is no such canvas. Nothing was done.";
    if (what === "open") {
      const kept = id === this.now?.id ? undefined : await this.get(id);
      if (!kept && id !== this.now?.id) return "This canvas can't be read. Nothing was done.";
      this.opened = kept;
      await this.offer(id);
      return "Everybody sees this canvas now.";
    }
    if (what === "add") {
      await this.offer(id);
      return "Everybody with the link can open this canvas now.";
    }
    return none;
  }

  private async forget(id: string): Promise<string> {
    // Also what was put aside or only half written, because it holds the same.
    const files = (await this.files()).filter(
      (one) => one === `${id}.json` || one === `${id}.json.new` || one.startsWith(`${id}${BROKEN}`),
    );
    if (!this.known.has(id) && files.length === 0)
      return "There is no such canvas. Nothing was done.";
    if (id === this.now?.id || id === this.opened?.id)
      return "This canvas is being shown. Nothing was done.";
    for (const one of files) await rm(join(this.folder, one), { force: true });
    this.unsaved.delete(id);
    this.known.delete(id);
    this.listed.delete(id);
    await this.writeList();
    return "Deleted for good.";
  }

  private files(): Promise<string[]> {
    return readdir(this.folder);
  }

  private file(id: string): string {
    return join(this.folder, `${id}.json`);
  }

  private async read(id: string): Promise<KeptCanvas | undefined> {
    try {
      const kept = JSON.parse(await readFile(this.file(id), "utf8")) as KeptCanvas;
      const named = namedOf(kept);
      if (named?.id !== id || !Number.isFinite(kept.changed) || !Array.isArray(kept.files))
        throw new Error("it isn't whole");
      return { ...named, changed: kept.changed, review: toReview(kept.review), files: kept.files };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      // Another one with this id must not be written over it.
      await rename(this.file(id), join(this.folder, `${id}${BROKEN}${this.clock()}`)).catch(
        () => {},
      );
      this.say("problem: a kept canvas can't be read; its file was put aside");
      return undefined;
    }
  }
}
