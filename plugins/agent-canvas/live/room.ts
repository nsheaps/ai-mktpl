// The program's side of the room: gives every page that says it's there the pictures and the last state.
import { fits } from "../agent-comms/link/common/channel";
import type { Room } from "./keys.ts";
import type { KeptCanvas, Names } from "./canvases.ts";
import { entryOf, isNumber } from "./opened.ts";
import type { Call, Other } from "./pages.ts";
import type { Review } from "./review.ts";
import { type Body, isNonce, LEVEL, sign } from "./signed.ts";

export type Ways = { brokers?: string[]; stun?: string[] };
export type RoomEvents = {
  open(page: string): void;
  frame(page: string, frame: Record<string, unknown>): void;
  /** The page has no connection any more. */
  gone(page: string): void;
};
/** The way to the pages: the link of Agent Comms, or the one on this computer. */
export type RoomLink = {
  /** Only a page with the code gets in. */
  listen(code: string): Promise<void>;
  send(page: string, frame: Record<string, unknown>): boolean;
  stop(): void;
};
type Unnumbered = Body extends infer One ? (One extends Body ? Omit<One, "n"> : never) : never;
/** Anybody with the link can send it, so nothing of it is taken but a size. */
const isSize = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 10_000;

const MOST_TURNED = 30;

type Offer = { pages: Other[]; call?: Call };
type Page = {
  nonce: string;
  n: number;
  has: Set<string>;
  /** What it can choose from, as it was sent last. */
  offer?: Offer;
  turn: Promise<void>;
  /** The older canvas that it asked for last, while it's still to be sent, and when one was sent last. */
  wants: string;
  answered: number;
};

const ANSWER_MS = 500;

export class LiveRoom {
  private readonly pages = new Map<string, Page>();
  private readonly link: RoomLink;
  private state: Unnumbered = { type: "nothing" };
  private others: Offer = { pages: [] };
  private files: ReadonlyMap<string, string> = new Map();
  /** Checksums of what was said to be too long. */
  private readonly long = new Set<string | number | bigint>();
  /** While it's running, no other text is said to be too long; the last one comes afterwards. */
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private held: (() => void) | undefined;
  /** The screen for which it was last said that something is too long. */
  private saidLong = "";
  /** When it was said that a number was opened or closed, and what waits its turn. */
  private saidTurned: number[] = [];
  private wanted: (() => void) | undefined;
  private quietAbout = false;
  /** What each page has open now, and since when. */
  private readonly reading = new Map<string, { number: string; since: number }>();
  private list: Names = { live: "", list: [], more: 0 };

  constructor(
    connect: (events: RoomEvents) => RoomLink,
    private readonly room: Room,
    private readonly say: (text: string) => void,
    /** An older canvas, only if it's in the list. */
    private readonly take: (id: string) => Promise<KeptCanvas | undefined> = async () => undefined,
    private readonly longEveryMs = 3 * 60_000,
    private readonly turnedEveryMs = 5000,
  ) {
    this.link = connect({
      // The same page may come back over a new connection without noticing, and then says nothing.
      open: (id) => {
        const page = this.pages.get(id);
        if (page) this.give(id, page, true);
      },
      frame: (id, frame) => {
        const { type, v, n, width, height } = frame;
        if ((type === "live.long" || type === "live.fits") && v === 1) {
          if (n !== this.pages.get(id)?.n || !isSize(width) || !isSize(height)) return;
          if (type === "live.long") this.tooLong(width, height);
          else this.fits(width, height);
          return;
        }
        if ((type === "live.opened" || type === "live.closed") && v === 1) {
          if (!this.pages.has(id) || !isNumber(frame.number)) return;
          const opened = type === "live.opened";
          this.note(id, opened ? frame.number : undefined);
          // A page that is back over a new connection only says what it had open before.
          if (frame.again !== true) this.turned(opened ? "opened" : "closed", frame.number);
          return;
        }
        if (type === "live.want") return this.want(id, frame);
        if (frame.type !== "live.hello" || frame.v !== 1 || !isNonce(frame.nonce)) return;
        const page = {
          nonce: frame.nonce,
          n: 0,
          has: new Set<string>(),
          turn: Promise.resolve(),
          wants: "",
          answered: -Infinity,
        };
        if (!this.pages.has(id)) this.say(`page there (${this.pages.size + 1} now)`);
        this.pages.set(id, page);
        this.reading.delete(id); // It may have been closed meanwhile; if not, the page says so.
        this.give(id, page);
      },
      gone: (id) => {
        this.reading.delete(id);
        if (this.pages.delete(id)) this.say(`page gone (${this.pages.size} now)`);
      },
    });
  }

  async open(): Promise<void> {
    await this.link.listen(this.room.code);
  }

  show(review: Review, files: ReadonlyMap<string, string>, late = false): void {
    this.set({ type: "show", review, late, needs: LEVEL }, files);
  }

  /** What else can be chosen on each page. The next `show` or the same one again takes it along. */
  offer(pages: Other[], call?: Call): void {
    this.others = { pages, call };
    if (this.state.type === "nothing") return; // They'd have nothing to stand beside.
    for (const [id, page] of this.pages) this.give(id, page);
  }

  /** Which canvases there are. Goes to the pages only if it has changed. */
  names(list: Names): void {
    if (Bun.deepEquals(list, this.list)) return;
    this.list = list;
    for (const [id, page] of this.pages)
      page.turn = page.turn
        .then(() => this.send(id, page, { type: "names", ...list }))
        .catch(() => this.say("problem: something couldn't be sent"));
  }

  nothing(now = false): void {
    this.set({ type: "nothing", now }, new Map());
  }

  /** Says goodbye first, so that no page goes on showing what nobody looks after.
   *  `now`: for good, not to be back in a moment. */
  async close(now = false): Promise<void> {
    this.nothing(now);
    await Promise.all([...this.pages.values()].map((page) => page.turn));
    if (this.pages.size > 0) await Bun.sleep(300);
    this.link.stop();
  }

  /** Nothing of the content is in it, because this may end up in a log.
   *  Once for each text, whichever page says it first, and not often: a list may change all the time. */
  private tooLong(width: number, height: number): void {
    if (this.state.type !== "show") return;
    const { title, columns, steps, menu } = this.state.review;
    const texts = steps.map((one) => one.text);
    const what = JSON.stringify([title, columns, texts, menu?.rows.map((one) => one.text)]);
    const sum = Bun.hash(what);
    if (this.long.has(sum)) return;
    if (this.quiet) {
      const { state } = this;
      this.held = () => this.state === state && this.tooLong(width, height);
      return;
    }
    this.long.add(sum);
    this.saidLong = `${width}x${height}`;
    this.quiet = setTimeout(() => {
      this.quiet = undefined;
      this.held?.();
      this.held = undefined;
    }, this.longEveryMs);
    this.quiet.unref();
    const where = menu ? "the list to come back to" : "what is shown now";
    this.say(
      `too long: ${where} doesn't fit on a screen of ${width}x${height} without scrolling, even in the smallest size. Please shorten it`,
    );
  }

  /** Only after it was said that it doesn't, and for the same screen. */
  private fits(width: number, height: number): void {
    if (this.saidLong !== `${width}x${height}`) return;
    this.saidLong = "";
    this.long.clear();
    this.say(`fits again: all of it can be seen on the screen of ${width}x${height}`);
  }

  /** Only a number that is in the list. Anybody with the link can send it, so it's said at most every five
   *  seconds, the latest one then, and thirty times in ten minutes. */
  private turned(what: "opened" | "closed", number: string): void {
    if (!this.isThere(number)) return;
    const now = Date.now();
    this.saidTurned = this.saidTurned.filter((one) => now - one < 120 * this.turnedEveryMs);
    const wait = (this.saidTurned.at(-1) ?? 0) + this.turnedEveryMs - now;
    if (this.wanted || wait > 0) {
      if (!this.wanted)
        setTimeout(() => {
          const last = this.wanted!;
          this.wanted = undefined;
          last();
        }, wait).unref();
      this.wanted = () => this.turned(what, number);
      return;
    }
    if (this.saidTurned.length < MOST_TURNED) {
      this.quietAbout = false;
      this.saidTurned.push(now);
      this.say(
        `${what}: number ${number}, on one page. Anybody with the link can do that, so it's no yes to anything`,
      );
    } else if (!this.quietAbout) {
      this.quietAbout = true;
      this.say(
        "opened: many numbers in a short time. For some minutes it isn't said which one is open now",
      );
    }
  }

  private isThere(number: string): boolean {
    return this.state.type === "show" && entryOf(this.state.review, number) !== undefined;
  }

  private note(id: string, number: string | undefined): void {
    if (number === undefined) this.reading.delete(id);
    else if (this.isThere(number) && this.reading.get(id)?.number !== number)
      this.reading.set(id, { number, since: Date.now() });
  }

  /** One line for the agent, or nothing. Only numbers, never what stands there. */
  openNow(now = Date.now()): string {
    const all = [...this.reading.values()].map(({ number, since }) => {
      const minutes = Math.floor((now - since) / 60_000);
      return `number ${number} (for ${minutes < 1 ? "less than a minute" : `${minutes} min`})`;
    });
    if (all.length === 0) return "";
    // Only the latest few: anybody with the link can open as many pages as they like.
    const [first, ...more] = all.slice(-4);
    const others = more.length > 0 ? ` on one page, ${more.join(", ")} on others` : "";
    const left = all.length > 4 ? `, and ${all.length - 4} more` : "";
    const pages = `${first}${others}${left}`;
    return `Open on the canvas now: ${pages}. Somebody with the link opened it; that's no yes to anything.`;
  }

  private set(state: Unnumbered, files: ReadonlyMap<string, string>): void {
    this.state = state;
    // The pages close a number by themselves when the agent shows something without it.
    for (const [id, { number }] of this.reading) if (!this.isThere(number)) this.reading.delete(id);
    this.files = new Map(files);
    for (const [id, page] of this.pages) this.give(id, page);
  }

  private give(id: string, page: Page, again = false): void {
    const { state, files, others, list } = this;
    const fresh = again || page.n === 0;
    page.turn = page.turn
      .then(async () => {
        if (again) {
          page.has.clear();
          page.offer = undefined;
        }
        if (fresh && list.list.length > 0) await this.send(id, page, { type: "names", ...list });
        if (page.offer !== others && (page.offer || others.pages.length > 0)) {
          page.offer = others;
          await this.send(id, page, { type: "pages", ...others });
        }
        await this.withPictures(id, page, files, state);
      })
      .catch(() => this.say("problem: something couldn't be sent"));
  }

  private async withPictures(
    id: string,
    page: Page,
    files: Iterable<[string, string]>,
    what: Unnumbered,
  ): Promise<void> {
    for (const [file, data] of files) {
      if (page.has.has(file)) continue;
      page.has.add(file);
      await this.send(id, page, { type: "picture", file, data });
    }
    await this.send(id, page, what);
  }

  /** Only this page gets it, at most one each half second. Of more, only the last one counts. */
  private want(id: string, frame: Record<string, unknown>): void {
    const page = this.pages.get(id);
    if (!page || frame.v !== 1 || typeof frame.id !== "string") return;
    if (!frame.id || frame.id.length > 40) return;
    const waits = page.wants !== "";
    page.wants = frame.id;
    if (waits) return;
    const rest = page.answered + ANSWER_MS - performance.now();
    if (rest > 0) setTimeout(() => this.answer(id, page), rest);
    else this.answer(id, page);
  }

  private answer(id: string, page: Page): void {
    page.turn = page.turn
      .then(async () => {
        const wanted = page.wants;
        page.wants = "";
        page.answered = performance.now();
        if (this.pages.get(id) !== page) return;
        const kept = await this.take(wanted);
        const what = { type: "kept", id: wanted, ...(kept && { review: kept.review }) } as const;
        await this.withPictures(id, page, kept?.files ?? [], what);
      })
      .catch(() => this.say("problem: something couldn't be sent"));
  }

  private async send(id: string, page: Page, what: Unnumbered): Promise<void> {
    const body = { ...what, n: ++page.n } as Body;
    const signed = await sign(this.room.signWith, page.nonce, body);
    // The other side would drop it without a word.
    if (!fits({ ...signed }))
      return this.say(
        `problem: this ${{ picture: "picture", pages: "list of pages" }[what.type as string] ?? "view"} is too large to be sent`,
      );
    // Not to a newer connection of the same page: it has made up another number.
    if (this.pages.get(id) === page) this.link.send(id, { ...signed });
  }
}
