// The connection to another computer of the user: what goes there, and what may come from there.
// Everything that has to arrive lies on disk until the hub over there has stored it, and is sent again after a break.
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { MAX_TEXT } from "../session/format.ts";
import { newId, writeComputer } from "./computer-file";
import { type Frame, isObject, list, name, Refusal, text } from "./frames";
import type { LinesFile } from "./lines-file";
import type { Log } from "./log";
import { AGAIN, type OnePassword, read, REFERENCE, WHY, type Why } from "./one-password";
import { MESSAGE_WAITS_MS } from "./outbox";

/** Rises when the two sides wouldn't understand each other any more. */
const PROTOCOL = 1;
/** The numbers of everything from over there begin with this, so that they can't be ones of this computer. */
const OTHER = "other.";
export const isOther = (id: string): boolean => id.startsWith(OTHER);
/** Whose number it is turns around on the way. */
const turned = (id: string): string => (isOther(id) ? id.slice(OTHER.length) : OTHER + id);

const SESSION = /^s-[0-9a-f]{8}$/;
const MESSAGE = /^m-[\w-]{1,40}$/;
const KEY = /^[me]-[\w-]{1,40}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const STATES = ["idle", "working", "compacting", "needs-user", "away"];
const MOST_SESSIONS = 100;
const MOST_NAME = 100;
/** What no session may write. Looked at on both sides, since the program over there can be another one. */
const isTooLong = (content: string): boolean => [...content].length > MAX_TEXT;
/** Longer than anything is sent again, also if the clocks differ. */
const KNOWN_MS = 2 * MESSAGE_WAITS_MS;

/** `stored`: over there, but not read. */
export type State = "waiting" | "stored" | "handed-over" | "expired" | "refused";
const ENDS = ["handed-over", "expired", "refused"];

const LEFT =
  "The other computer has ended the connection. The user can connect the two again with a new code.";
const ENDED = "The connection to the other computer was ended.";

/** How it stands, for the user. No names in it: those were chosen over there. */
const TEXTS = {
  off: "This computer isn't connected to another one.",
  left: LEFT,
  "old-here": "The agent-comms on this computer is too old for the other one. Update it here.",
  "old-there": "The agent-comms on the other computer is too old for this one. Update it there.",
  here: "Connected.",
  starting: "The connection is just being started.",
  "no-link": "The program for the connection can't start.",
  "no-meeting": "No meeting point can be reached: there is no internet, or this network blocks it.",
  waiting:
    "The other computer hasn't answered yet: it is off, agent-comms isn't running there, or it has another code. If it has lost its code, make a new one.",
  "no-way":
    "The two computers find each other, but no direct connection opens: a network or a VPN blocks it.",
  clock: "The clocks of the two computers differ by more than five minutes. Set them right.",
  taken: "This code belongs to another computer already. Make a new one.",
  asking:
    "1Password is being asked for the password. It may want the user's fingerprint on this computer now.",
  ...WHY,
};
/** The same, where the code comes from 1Password. */
const FROM_ENTRY: Partial<Record<How, string>> = {
  waiting:
    "The other computer hasn't answered yet: it is off, agent-comms isn't running there, or it doesn't have the password from the same entry. One of the two has to be set to wait, and the other one not.",
  taken:
    "This connection belongs to another computer already. Set the reference again on the computer that waits.",
};
export type How = keyof typeof TEXTS;
/** What the link can say. */
const FROM_LINK = ["starting", "no-meeting", "waiting", "no-way", "clock", "taken"];
/** Then nothing gets there, however long it waits. */
const HOPELESS: How[] = ["off", "left", "old-here", "old-there", "taken"];

/** What the user's program has written, or a session with the reference of an entry in 1Password. */
interface Settings {
  /** Not there: 1Password hasn't given it yet. */
  code?: string;
  /** Of the entry in 1Password that the code is made from. Then the code is never in the file. */
  reference?: string;
  /** `op` gets the service token. */
  token?: boolean;
  /** The code was made here, so this side waits and the other one calls. */
  made: boolean;
  /** Of this connection, not of the computer: a new code has a new one. The calling side is known by it. */
  id: string;
  /** Of this computer, for the other one. */
  name: string;
}

interface Item {
  key: string;
  at: number;
  frame: Frame;
  /** Who sent the message. Not there for the end of a message from over there. */
  by?: string;
  to?: string;
  /** The connection it is meant for, by the id in the settings. It never goes over another one. */
  way?: string;
  state: State;
  /** It was on the line once, so it may have arrived although nobody has confirmed it. */
  tried?: boolean;
  /** What became of it, whole, for a repeat. */
  end?: Frame;
  /** The end is known, and the sender wasn't there to hear it. */
  untold?: Frame;
  /** The connection on which it was sent last. */
  on?: object;
}

export interface Shown {
  id: string;
  name: string;
  state: string;
}

interface Listed {
  way?: string;
  other?: { name: string; sessions?: Shown[] };
}

export interface Site {
  /** To the link, if it is connected. */
  toLink(frame: Frame): void;
  /** Why the link can't start. */
  noLink(): string | undefined;
  /** There is a code, so the link is needed. */
  wantLink(): void;
  /** The connection has ended for good: nobody shares any more, and each hears that. */
  part(): void;
  /** Those that have joined for the other computer, and nobody else. */
  joined(): Shown[];
  /** Stores a message for a session here, or says why not. */
  take(message: Frame, to: string): Frame | undefined;
  /** Whether a message here has this identifier. */
  hasUuid(uuid: string): boolean;
  /** Messages from over there that are stored here and not read yet. */
  taken(): string[];
  /** The end of a message that a session here has sent. Whether that session could be told. */
  ended(by: string, message: string, end: Frame): boolean;
}

export class Computer {
  private settings?: Settings;
  private readAt = "";
  private items = new Map<string, Item>();
  private seen = new Map<string, { at: number; way?: string; uuid?: string }>();
  private count = 0;
  private isLinked = false;
  /** New for each connection, and when the hub over there has started anew. Not there: nobody is there. */
  private line?: object;
  private other?: { name: string; sessions?: Shown[] };
  private said = "";
  /** The connection that the other side has ended, by its id. Kept, since nobody will come any more. */
  private left?: string;
  /** Who was there last, for the time after a restart of the hub until they are connected again. */
  private listedOn: Listed = {};
  /** The connection that the sessions have joined for. Not there: none yet, so they wait for the first one. */
  private joinedFor?: string;
  /** The first computer that came with this code, by the id in its settings. Nobody else is let in, ever. */
  private partner: { way?: string; id?: string } = {};
  /** The computer that is on the line, by the same id. */
  private who?: string;
  private how: How = "starting";
  private since = 0;
  private misfit?: "old-here" | "old-there";
  /** Why there is no code from 1Password. */
  private why?: Why;
  private asking?: Promise<void>;
  /** Read a moment ago for the settings that are being written. */
  private fetched?: { reference: string; code: string };

  constructor(
    private readonly path: string,
    private readonly out: LinesFile,
    private readonly known: LinesFile,
    private readonly now: () => number,
    private readonly log: Log,
    private readonly boot: string,
    private readonly site: Site,
    private readonly onePassword: OnePassword = {},
  ) {
    for (const line of out.read()) this.restore(line);
    for (const { key, at, way, uuid } of known.read())
      this.seen.set(String(key), { at: Number(at), way, uuid } as { at: number });
    // Killed between the two files.
    for (const message of site.taken())
      if (!this.seen.has(turned(message))) this.see(turned(message));
    this.readSettings();
    this.belong(); // Also if the code went while the hub didn't run.
    if (this.settings && this.settings.id === this.listedOn.way && this.left !== this.settings.id)
      this.other = this.listedOn.other;
    this.sweep();
  }

  private restore(line: Frame): void {
    const key = String(line.key);
    const known = this.items.get(key);
    if (line.op === "add") {
      const { at, frame, by, to, way, state, tried, end, untold } = line as unknown as Item;
      this.items.set(key, { key, at, frame, by, to, way, state, tried, end, untold });
    } else if (line.op === "gone") this.items.delete(key);
    else if (line.op === "listed") this.listedOn = line as unknown as Listed;
    else if (line.op === "partner") this.partner = { way: String(line.way), id: String(line.id) };
    else if (line.op === "joined-for") this.joinedFor = line.way as string | undefined;
    else if (line.op === "left") this.left = line.way as string | undefined;
    else if (line.op === "tried" && known) known.tried = true;
    else if (line.op === "untold" && known) known.untold = line.end as Frame | undefined;
    else if (line.op === "state" && known) {
      known.state = line.state as State;
      known.end = line.end as Frame | undefined;
    }
  }

  /** For the keys of repeats, which are stored in the same lines as their messages. */
  lines(): Frame[] {
    return this.out.read();
  }

  // --- The code ---

  /** The user's program writes the file, also while the hub runs. */
  private readSettings(): void {
    let at = "";
    let found: Settings | undefined;
    try {
      const { mtimeMs, size: bytes, ino } = statSync(this.path);
      at = `${mtimeMs} ${bytes} ${ino}`;
      if (at === this.readAt) return;
      const value: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (isObject(value))
        found = {
          ...(value.reference === undefined
            ? { code: name(value, "code") }
            : { reference: name(value, "reference"), token: value.token === true }),
          made: value.made === true,
          id: name(value, "id"),
          name: name(value, "name"),
        };
    } catch (error) {
      if (at === this.readAt) return;
      // Never what is in it.
      if (at) this.log.write("computer.unreadable", { error: (error as Error).name });
    }
    this.readAt = at;
    const before = this.settings;
    const isSame =
      before?.id === found?.id &&
      before?.reference === found?.reference &&
      (found?.reference !== undefined || before?.code === found?.code);
    if (found?.reference) {
      if (isSame) found.code = before?.code;
      else if (this.fetched?.reference === found.reference) found.code = this.fetched.code;
      this.fetched = undefined;
    }
    if (before && !isSame) this.leave();
    this.settings = found;
    if (!isSame) {
      this.how = "starting";
      this.misfit = undefined;
      this.sweep();
      this.belong();
    }
    if (!isSame) {
      this.why = undefined;
      if (found?.reference && !found.code) void this.ask();
    }
    this.begin();
  }

  private begin(): void {
    if (!this.settings?.code) return;
    this.site.wantLink();
    if (this.isLinked) this.open();
  }

  /** Asks 1Password once. Never by itself again: each time can be a question on the user's screen. */
  private ask(): Promise<void> {
    this.asking ??= this.askFor().finally(() => (this.asking = undefined));
    return this.asking;
  }

  private async askFor(): Promise<void> {
    const { settings } = this;
    if (!settings?.reference || settings.code) return;
    const result = await read(settings.reference, settings.token === true, this.onePassword);
    this.log.write("computer.password", { result: "why" in result ? result.why : "there" });
    // Other settings have come meanwhile, or none.
    const now = this.settings;
    if (now?.id !== settings.id || now.reference !== settings.reference) return this.askFor();
    this.why = "why" in result ? result.why : undefined;
    if ("why" in result) return;
    now.code = result.code;
    this.begin();
  }

  /** A session asks for it, so 1Password may be asked again. Until it has answered. */
  again(): Promise<void> {
    return this.ask();
  }

  /** A session gives the reference of the entry, after its user's yes. */
  async from(frame: Frame): Promise<void> {
    const reference = name(frame, "reference");
    if (!REFERENCE.test(reference))
      throw new Refusal(
        "bad-frame",
        "This is no reference to an entry in 1Password: those look like op://vault/entry/password. If it was the password itself, change it in 1Password.",
      );
    const [made, token] = [frame.waits === true, frame.token === true];
    const before = this.settings;
    const isSame =
      before?.reference === reference && before.made === made && before.token === token;
    if (before && !isSame && frame.replace !== true)
      throw new Refusal(
        "bad-frame",
        "This computer has a connection already, and it would end. Ask the user; after their yes, the same again with replace true.",
      );
    if (this.asking) throw new Refusal("bad-frame", TEXTS.asking);
    // The one that waits belongs to the first computer that comes. Set again without being connected, it is free.
    const id = isSame && (!made || this.line) ? before.id : newId();
    if (!isSame || id !== before.id) {
      if (before?.code && !isSame) {
        // What works goes on until there is something in its place.
        const reading = read(reference, token, this.onePassword);
        this.asking = reading.then(() => undefined);
        const result = await reading;
        this.asking = undefined;
        if ("why" in result)
          throw new Refusal("bad-frame", `${WHY[result.why]} The connection stays as it was.`);
        this.fetched = { reference, code: result.code };
      } else if (isSame && before.code) this.fetched = { reference, code: before.code };
      writeComputer(this.path, { reference, token, made }, id);
      this.readSettings();
    }
    await this.ask();
  }

  private open(): void {
    if (!this.settings?.code) return;
    const { code, made, id } = this.settings;
    const only = this.partner.way === id ? this.partner.id : undefined;
    this.site.toLink({ type: "computer.open", code, made, id, ...(only ? { only } : {}) });
  }

  /** Another computer than the one this code belongs to. The calling side can only meet the one that made it. */
  private isStranger(): boolean {
    const { made, id } = this.settings as Settings;
    if (!made) return false;
    return this.who === undefined || (this.partner.way === id && this.partner.id !== this.who);
  }

  /** The first one that says a right hello has the code for good. */
  private bind(): void {
    const { made, id: way } = this.settings as Settings;
    if (!made || this.partner.way === way) return;
    this.partner = { way, id: this.who };
    this.out.add({ op: "partner", ...this.partner });
    // The link looks too. Not `computer.open`: then it would say again that somebody is there.
    this.site.toLink({ type: "computer.only", only: this.who });
  }

  private leave(): void {
    if (this.line) this.send({ type: "computer.bye" });
    this.site.toLink({ type: "computer.close" });
    this.apart();
  }

  private setLeft(way: string | undefined): void {
    if (this.left === way) return;
    this.left = way;
    this.out.add({ op: "left", way });
  }

  /** Joining is for one connection. Whoever joined before the first code came stays joined. */
  private belong(): void {
    const way = this.settings?.id === this.left ? undefined : this.settings?.id;
    if (this.joinedFor === way) return;
    if (this.joinedFor !== undefined) this.site.part();
    this.joinedFor = way;
    this.out.add({ op: "joined-for", way });
  }

  private apart(): void {
    this.line = this.other = undefined;
    for (const item of [...this.waiting(), ...this.unread()]) this.giveUp(item, ENDED);
  }

  private waiting(): Item[] {
    return [...this.items.values()].filter(({ state }) => state === "waiting");
  }

  /** Over there, and what became of them hasn't come back yet. */
  private unread(): Item[] {
    return [...this.items.values()].filter(({ state }) => state === "stored");
  }

  /** What may not go out any more: it was for another connection, or its sender doesn't share any more. */
  private sweep(): void {
    for (const item of this.unread()) if (item.way !== this.settings?.id) this.giveUp(item, ENDED);
    const waiting = this.waiting();
    if (waiting.length === 0) return;
    const joined = new Set(this.site.joined().map(({ id }) => id));
    for (const item of waiting) {
      if (item.way !== this.settings?.id) this.giveUp(item, ENDED);
      // What is on the line now is confirmed in a moment.
      else if (item.by !== undefined && !joined.has(item.by) && (!item.on || item.on !== this.line))
        this.giveUp(item, "This session has stopped sharing with the other computer.");
    }
  }

  private giveUp(item: Item, why: string): void {
    if (item.by === undefined) return this.drop(item.key);
    const text =
      item.state === "stored" ? `${why} It got there, but maybe nobody has read it.` : why;
    this.end(item, { state: "refused", text, ...(item.tried ? { unsure: true } : {}) });
  }

  get isOpen(): boolean {
    return this.settings !== undefined;
  }

  // --- The link ---

  linked(isLinked: boolean): void {
    this.isLinked = isLinked;
    if (isLinked) this.open();
    else this.line = undefined;
  }

  fromLink(frame: Frame): void {
    if (!this.settings) return;
    if (frame.type === "computer.how") {
      if (FROM_LINK.includes(String(frame.how))) this.how = frame.how as How;
      return;
    }
    if (frame.type === "computer.here") {
      this.who = typeof frame.who === "string" ? frame.who : undefined;
      if (frame.here === true && this.isStranger()) {
        this.line = undefined;
        return this.log.write("computer.stranger");
      }
      this.line = this.misfit = undefined;
      this.how = frame.here === true ? "starting" : "waiting";
      this.log.write("computer", { here: frame.here === true });
      if (frame.here === true) this.hello(false);
      return;
    }
    if (!isObject(frame.frame)) throw new Refusal("bad-frame", 'The field "frame" is missing.');
    this.fromThere(frame.frame);
  }

  private send(frame: Frame): void {
    this.site.toLink({ type: "computer.send", frame: { v: 1, ...frame } });
  }

  private hello(isAnswer: boolean): void {
    this.send({
      type: "computer.hello",
      protocol: PROTOCOL,
      name: this.settings?.name.slice(0, MOST_NAME),
      ...(isAnswer ? { answer: true } : {}),
    });
  }

  /** The only frames that may come from there. Whatever else is in them isn't looked at. */
  private fromThere(frame: Frame): void {
    if (frame.type === "computer.hello") return this.greeted(frame);
    if (!this.line) throw new Refusal("unknown", "The other computer hasn't said its version.");
    switch (frame.type) {
      case "computer.sessions":
        return this.listed(frame);
      case "computer.message":
        return this.once(frame, () => this.message(frame));
      case "computer.end":
        return this.once(frame, () => this.ended(frame));
      case "computer.stored":
        return this.stored(name(frame, "key"));
      case "computer.bye":
        this.log.write("computer.bye");
        this.setLeft(this.settings?.id);
        this.apart();
        return this.belong();
      default:
        throw new Refusal("bad-frame", "This may not come from another computer.");
    }
  }

  private greeted(frame: Frame): void {
    if (this.isStranger()) throw new Refusal("unknown", "This code belongs to another computer.");
    const isAnswer = frame.answer === true;
    // Its hub or link may have started anew, and then it needs the same from here.
    if (!isAnswer) this.hello(true);
    if (frame.protocol !== PROTOCOL) {
      this.line = undefined;
      this.misfit = Number(frame.protocol) > PROTOCOL ? "old-here" : "old-there";
      this.log.write("computer.version", { protocol: Number(frame.protocol) || 0 });
      return;
    }
    if (isAnswer && this.line) return;
    const called = name(frame, "name").slice(0, MOST_NAME); // Before anything else: without one it binds nobody.
    this.bind();
    this.setLeft(undefined);
    this.belong();
    if (!this.line) this.since = this.now();
    this.misfit = undefined;
    this.line = {};
    this.other = { ...this.other, name: called };
    this.said = "";
    this.look();
    this.deliver();
  }

  private listed(frame: Frame): void {
    const sessions = list(frame, "sessions", MOST_SESSIONS).map((one) => {
      const id = name(one, "id");
      if (!SESSION.test(id)) throw new Refusal("bad-frame", "This is no number of a session.");
      const state = String(one.state);
      return {
        id: OTHER + id,
        name: name(one, "name").slice(0, MOST_NAME),
        state: STATES.includes(state) ? state : "idle",
      };
    });
    if (!this.other) return;
    this.other.sessions = sessions;
    this.listedOn = { way: this.settings?.id, other: { ...this.other } };
    this.out.add({ op: "listed", ...this.listedOn });
  }

  /** What was stored already is only confirmed again. */
  private once(frame: Frame, take: () => string | void): void {
    const key = name(frame, "key");
    if (!KEY.test(key)) throw new Refusal("bad-frame", "This is no number of a message.");
    if (!this.seen.has(key)) {
      const uuid = take();
      this.see(key, uuid || undefined);
    }
    this.send({ type: "computer.stored", key });
  }

  private see(key: string, uuid?: string): void {
    const at = this.now();
    const way = this.settings?.id;
    this.known.add({ key, at, way, uuid });
    this.seen.set(key, { at, way, uuid });
  }

  /**
   * A message keeps its identifier from over there. One that is none, or that another message here has already,
   * gets a new one here: it still arrives, and no link or report can mean the wrong message.
   */
  private uuidOf(frame: Frame): string {
    const { uuid } = frame;
    if (uuid === undefined) return randomUUID(); // an older one over there
    const isTaken = (one: string) =>
      this.site.hasUuid(one) ||
      [...this.seen.values()].some((known) => known.uuid === one) ||
      [...this.items.values()].some((item) => item.frame.uuid === one);
    if (typeof uuid === "string" && UUID.test(uuid) && !isTaken(uuid)) return uuid;
    this.log.write("computer.uuid", { message: OTHER + String(frame.key) });
    return randomUUID();
  }

  private message(frame: Frame): string {
    const message = name(frame, "key");
    const { from, at, answers } = frame;
    if (!isObject(from) || !SESSION.test(name(from, "id")) || !MESSAGE.test(message))
      throw new Refusal("bad-frame", "This is no message.");
    const content = text(frame, "text");
    const uuid = this.uuidOf(frame);
    const now = this.now();
    const refused = isTooLong(content)
      ? { text: "This is too long." }
      : this.site.take(
          {
            type: "message",
            message: OTHER + message,
            uuid,
            // Where it is from is said here, whatever else is in the frame.
            from: {
              id: OTHER + String(from.id),
              name: name(from, "name").slice(0, MOST_NAME),
              kind: "agent",
              computer: this.other?.name,
            },
            // Its clock can be wrong, but nothing was sent later than now.
            at: Number.isSafeInteger(at) ? Math.min(Number(at), now) : now,
            text: content,
            ...(typeof answers === "string" && answers && answers.length <= 60 ? { answers } : {}),
          },
          name(frame, "to"),
        );
    if (refused) this.reportEnd(OTHER + message, { state: "refused", ...refused });
    return uuid;
  }

  private ended(frame: Frame): void {
    const item = this.items.get(name(frame, "message"));
    const { state, code, end } = frame;
    // Only about a message that went there, and only once.
    if (item?.by === undefined || item.way !== this.settings?.id) return;
    if (ENDS.includes(item.state) || !ENDS.includes(String(state))) return;
    this.end(item, {
      state,
      ...(state === "refused" ? { text: String(frame.text ?? "").slice(0, 200) } : {}),
      ...(code === "limit" && Number.isSafeInteger(end) ? { code, end } : {}),
    });
  }

  private stored(key: string): void {
    const item = this.items.get(key);
    if (item?.by === undefined) this.drop(key);
    else if (item.state === "waiting") this.become(item, "stored");
  }

  // --- What goes there ---

  status(): Frame {
    const how = this.stands();
    const why = how === "no-link" ? this.site.noLink() : undefined;
    const own = this.settings?.reference ? FROM_ENTRY[how] : undefined;
    const text = `${own ?? TEXTS[how]}${how in WHY ? AGAIN : ""}`;
    return {
      how,
      text: why ? `${text} ${why}` : text,
      ...(how === "here" ? { name: this.other?.name, since: this.since } : {}),
    };
  }

  private stands(): How {
    if (!this.settings) return "off";
    if (!this.settings.code) return this.asking ? "asking" : (this.why ?? "asking");
    if (this.left === this.settings.id) return "left";
    if (this.misfit) return this.misfit;
    if (this.line) return "here";
    return this.site.noLink() === undefined ? this.how : "no-link";
  }

  /** Those over there, for a session that has joined. */
  view(): Frame | undefined {
    if (!this.other) return undefined;
    const { name: called, sessions = [] } = this.other;
    return { name: called, here: this.line !== undefined, sessions };
  }

  nameOf(id: string): string | undefined {
    return this.other?.sessions?.find((one) => one.id === id)?.name;
  }

  /** Why nothing can be sent to anybody there, however long it waits. */
  whyNobody(): string | undefined {
    const how = this.stands();
    return HOPELESS.includes(how) ? TEXTS[how] : undefined;
  }

  /** Why nothing can be sent to this session. */
  whyNot(id: string): string | undefined {
    const nobody = this.whyNobody();
    if (nobody) return nobody;
    // An old number could be of the computer before, so nothing goes out on the word of its form alone.
    const sessions = this.other?.sessions;
    if (!sessions) return "The other computer hasn't said yet which sessions are there.";
    return sessions.some((one) => one.id === id)
      ? undefined
      : "There is no such session on the other computer.";
  }

  /** Only from a session that has joined. `once` makes a repeat known, and is stored with it. */
  queue(
    { message, uuid }: { message: string; uuid: string },
    from: Shown,
    to: string,
    content: string,
    answers: unknown,
    once?: object,
  ): void {
    if (isTooLong(content))
      throw new Refusal(
        "too-large",
        `A message to another computer may have ${MAX_TEXT} characters at most.`,
      );
    this.add(
      message,
      {
        type: "computer.message",
        uuid,
        from: { id: from.id, name: from.name.slice(0, MOST_NAME) },
        to: turned(to),
        at: this.now(),
        text: content,
        ...(typeof answers === "string" ? { answers: turned(answers) } : {}),
      },
      { by: from.id, to, once },
    );
  }

  /** What became of a message that a session over there has sent. */
  reportEnd(message: string, end: Frame): void {
    // Only to the computer it came from.
    const known = this.seen.get(turned(message));
    if (known && known.way !== this.settings?.id) return;
    this.count += 1;
    const frame = { type: "computer.end", message: turned(message), ...end };
    this.add(`e-${this.boot.slice(2)}-${this.count}`, frame, {});
    this.deliver();
  }

  /** For a repeat: all that is known, since "refused" alone would hide that it may have arrived. */
  endOf(message: string): Frame | undefined {
    const item = this.items.get(message);
    return item && (item.end ?? { state: item.state });
  }

  private add(key: string, frame: Frame, more: { by?: string; to?: string; once?: object }): void {
    const { once, ...rest } = more;
    const way = this.settings?.id;
    const item: Item = { key, at: this.now(), frame, way, state: "waiting", ...rest };
    this.out.add({ op: "add", ...item, once });
    this.items.set(key, item);
  }

  deliver(): void {
    this.sweep();
    const { line } = this;
    if (!line) return;
    for (const item of this.waiting()) {
      if (item.on === line) continue;
      item.on = line;
      if (!item.tried) this.out.add({ op: "tried", key: item.key });
      item.tried = true;
      this.send({ ...item.frame, key: item.key });
    }
  }

  private become(item: Item, state: State, end?: Frame): void {
    this.out.add({ op: "state", key: item.key, state, end });
    item.state = state;
    item.end = end;
  }

  private end(item: Item, end: Frame): void {
    const full = { to: item.to, uuid: item.frame.uuid, ...end };
    this.become(item, end.state as State, full);
    if (this.site.ended(item.by as string, item.key, full)) return;
    this.out.add({ op: "untold", key: item.key, end: full });
    item.untold = full;
  }

  /** A session has connected again. It hears what became of its messages meanwhile. */
  isBack(session: string): void {
    for (const item of this.items.values()) {
      if (item.by !== session || !item.untold) continue;
      if (!this.site.ended(session, item.key, item.untold)) return;
      this.out.add({ op: "untold", key: item.key });
      item.untold = undefined;
    }
  }

  private drop(key: string): void {
    if (!this.items.delete(key)) return;
    this.out.add({ op: "gone", key });
  }

  /** Nothing goes out if only somebody has changed who hasn't joined. */
  look(): void {
    if (!this.line) return;
    const sessions = this.site
      .joined()
      .slice(0, MOST_SESSIONS)
      .map((one) => ({ ...one, name: one.name.slice(0, MOST_NAME) }));
    const said = JSON.stringify(sessions);
    if (said === this.said) return;
    this.said = said;
    this.send({ type: "computer.sessions", sessions });
  }

  tick(): void {
    this.readSettings();
    this.sweep();
    this.look();
  }

  tidy(): void {
    const now = this.now();
    for (const item of [...this.items.values()]) {
      if (item.at < now - KNOWN_MS) {
        if (item.state === "stored")
          this.giveUp(item, "Nothing more was heard of it for two days.");
        else this.items.delete(item.key);
      } else if (item.at < now - MESSAGE_WAITS_MS && item.state === "waiting") {
        if (item.by === undefined) this.items.delete(item.key);
        else this.end(item, { state: "expired" });
      }
    }
    // The keys of repeats are in the file of the messages by now.
    this.out.replace([
      ...(this.left ? [{ op: "left", way: this.left }] : []),
      ...(this.joinedFor ? [{ op: "joined-for", way: this.joinedFor }] : []),
      ...(this.partner.way ? [{ op: "partner", ...this.partner }] : []),
      ...(this.listedOn.way ? [{ op: "listed", ...this.listedOn }] : []),
      ...[...this.items.values()].map(({ on: _, ...item }) => ({ op: "add", ...item })),
    ]);
    for (const [key, { at }] of this.seen) if (at < now - KNOWN_MS) this.seen.delete(key);
    this.known.replace([...this.seen].map(([key, one]) => ({ key, ...one })));
  }
}
