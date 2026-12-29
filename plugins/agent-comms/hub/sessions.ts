// The sessions on this Mac: who is there, and messages between them.
import { createHash, randomUUID } from "node:crypto";
import { leftAt } from "../session/store.ts";
import { type Computer, isOther, type Shown } from "./computer";
import { type Frame, isObject, name, optionalText, Refusal, size, text, whole } from "./frames";
import { MAX_FRAME } from "./frames";
import { Keys, type Known, type Sent } from "./keys";
import { Limits } from "./limits";
import type { LinesFile } from "./lines-file";
import type { Log } from "./log";
import { type Item, MESSAGE_WAITS_MS, Outbox } from "./outbox";
import { startOf } from "./started";

/** A connection of a session, as far as this file needs it. */
export interface Connection {
  /** It passes on news about messages. */
  messages?: boolean;
  send(frame: Frame): void;
}

/** `watch` gets the frames of a call, `watch.messages` the messages from other sessions. */
export type WatchRole = "watch" | "watch.messages";

export interface Watcher {
  connection: Connection;
  role: WatchRole;
}

export interface Session {
  /** The name others use for it in frames. Stays the same when the session restarts. */
  readonly address: string;
  /** Its own ids. More than one after `/clear`, which gives a session a new id. */
  ids: string[];
  pid: number;
  title: string;
  cwd: string;
  program: string;
  tools: Set<Connection>;
  /** In the order in which they came. Two plugins in one session can each have their own. */
  watchers: Watcher[];
  seenAt: number;
  state?: string;
  model?: string;
  effort?: string;
  /** How full its context is, in tokens. Not there: not known. */
  context?: Context;
  /** Not there until the session has sent its list, which is not the same as an empty one. */
  tasks?: Frame[];
  /** Tasks that aren't in the list, because it would be too long. */
  leftOut?: number;
  /** It has joined for the user's other computer. Off until it says so itself. */
  shared?: boolean;
  /** When it joined for it. A leaving after that ends it, also one that the hub didn't hear of. */
  sharedAt?: number;
  /** Its joining ended with the connection, and it hasn't heard that yet. */
  parted?: boolean;
}

export interface Context {
  used: number;
  size: number;
  /** There the session compacts it by itself. */
  compactsAt?: number;
}

/** So long a sender waits for the answer whether the message was handed over. */
const HAND_OVER_MS = 2000;
/** So long a session may be gone, or a new hub wait for it, and its name still counts. */
const SHORTLY_AWAY_MS = 60_000;
/**
 * So long a message waits for `ps`, for all sessions together: everything else, also the call of the user,
 * waits with it. After that, the hub doesn't ask again for so long.
 */
const PS_MS = 250;
const PS_PAUSE_MS = 10_000;
const CLAUDE = "claude-code";
const STATES = ["idle", "working", "compacting", "needs-user"];

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** Odd numbers count as not known: they are no reason to refuse the rest of the state. */
function contextOf(value: unknown): Context | undefined {
  const { used, size, compactsAt } = (value ?? {}) as Record<string, unknown>;
  if (!isCount(used) || !isCount(size) || size === 0) return;
  return { used, size, ...(isCount(compactsAt) && compactsAt > 0 ? { compactsAt } : {}) };
}

export const isHere = (session: Session): boolean =>
  session.tools.size > 0 || session.watchers.length > 0;

/** The newest watcher with this role. When it ends, the one before it counts again. */
export const watcherOf = (session: Session | undefined, role: WatchRole): Connection | undefined =>
  session?.watchers.findLast((watcher) => watcher.role === role)?.connection;

/** Is there a process with this number? One of another user counts, too. */
const runs = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false; // not known
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The answer has an entry for each and must fit in one frame: it was dropped with 7,500, and the sender heard nothing. */
const MOST_RECEIVERS = 1000;
/** Whether news about messages gets through to it now. Otherwise it is kept. */
export const hearsNews = ({ tools }: { tools: Session["tools"] }) =>
  [...tools].some(({ messages }) => messages);
const isSession = (receiver: { address: string }): receiver is Session => "ids" in receiver;

export class Sessions {
  private sessions = new Map<string, Session>();
  private outbox: Outbox;
  private keys = new Keys();
  /** Senders that don't know yet what became of a message. More than one if it was sent again. */
  private waiting = new Map<string, { answers: ((end: Frame) => void)[]; until: number }>();
  private count = 0;
  private abroad?: Computer;
  private readonly startedAt: number;
  private noPsUntil = 0;

  constructor(
    private readonly file: LinesFile,
    private readonly messages: LinesFile,
    private readonly now: () => number,
    private readonly log: Log,
    private readonly boot: string,
    private readonly limits = new Limits(now),
  ) {
    this.startedAt = now();
    for (const line of file.read()) this.restore(line);
    this.outbox = new Outbox(messages);
    const lines = messages.read();
    this.outbox.load(lines);
    this.keys.load(lines);
    this.tidy();
  }

  private restore(line: Frame): void {
    this.sessions.set(String(line.address), {
      address: String(line.address),
      ids: line.ids as string[],
      pid: Number(line.pid) || 0,
      title: String(line.title),
      cwd: String(line.cwd),
      program: String(line.program),
      seenAt: Number(line.seenAt),
      ...(line.shared === true ? { shared: true, sharedAt: Number(line.sharedAt) || 0 } : {}),
      ...(line.parted === true ? { parted: true } : {}),
      tools: new Set(),
      watchers: [],
    });
  }

  /** Rewrites both files without what is over, and forgets sessions that have been away for a day. */
  tidy(): void {
    const before = this.now() - MESSAGE_WAITS_MS;
    for (const item of this.outbox.expire(before)) this.report(item, "expired");
    this.keys.expire(before);
    this.limits.tidy();
    for (const session of this.sessions.values()) {
      if (isHere(session)) session.seenAt = this.now();
      else if (session.seenAt < this.now() - MESSAGE_WAITS_MS)
        this.sessions.delete(session.address);
    }
    this.save();
    this.messages.replace([...this.keys.lines(), ...this.outbox.lines()]);
  }

  private save(): void {
    this.file.replace(
      [...this.sessions.values()].map(
        ({ address, ids, pid, title, cwd, program, seenAt, shared, sharedAt, parted }) => ({
          address,
          ids,
          pid,
          title,
          cwd,
          program,
          seenAt,
          shared,
          sharedAt,
          parted,
        }),
      ),
    );
  }

  /**
   * Finds the session of a `hello`. In Claude Code by the running process first, since `/clear` gives a new
   * id that not every part of a session hears of. Another program can run several sessions in one process,
   * so there only the id counts.
   */
  hello(frame: Frame): Session {
    if (!isObject(frame.session)) throw new Refusal("bad-frame", 'The field "session" is missing.');
    const said = frame.session;
    const id = name(said, "id");
    const pid = whole(said, "pid");
    const all = [...this.sessions.values()];
    // A process id only counts while the session is connected, since the system uses numbers again.
    const isClaude = said.program === CLAUDE;
    const session =
      (isClaude
        ? all.find((s) => s.pid === pid && s.program === CLAUDE && isHere(s))
        : undefined) ??
      all.find((s) => s.ids.includes(id)) ??
      this.create(id);
    session.pid = pid;
    if (!session.ids.includes(id)) session.ids.push(id);
    session.title = (optionalText(said, "title") || session.title).slice(0, 500);
    session.cwd = optionalText(said, "cwd") ?? session.cwd;
    session.program = optionalText(said, "program") ?? session.program;
    session.seenAt = this.now();
    this.save();
    return session;
  }

  private create(id: string): Session {
    const session: Session = {
      address: `s-${createHash("sha256").update(id).digest("hex").slice(0, 8)}`,
      ids: [],
      pid: 0,
      title: "",
      cwd: "",
      program: "unknown",
      seenAt: this.now(),
      tools: new Set(),
      watchers: [],
    };
    this.sessions.set(session.address, session);
    return session;
  }

  /** Until a title is known, a session is called by its folder and a short id. */
  nameOf(session: Session): string {
    if (session.title) return session.title;
    return `${session.cwd.split("/").filter(Boolean).at(-1) ?? "session"} ${session.address.slice(2, 6)}`;
  }

  setState(session: Session, frame: Frame): void {
    if (frame.state !== undefined && !STATES.includes(text(frame, "state")))
      throw new Refusal("bad-frame", `"state" is one of: ${STATES.join(", ")}.`);
    session.state = optionalText(frame, "state") ?? session.state;
    session.model = optionalText(frame, "model") ?? session.model;
    session.effort = optionalText(frame, "effort") ?? session.effort;
    // `null` means not known any more, such as after a compaction. Without the field nothing is said.
    if (frame.context !== undefined) session.context = contextOf(frame.context);
    const title = optionalText(frame, "title");
    if (!title || title === session.title) return;
    session.title = title.slice(0, 500);
    this.save();
  }

  /** By the id of its conversation. */
  withId(id: string): Session | undefined {
    return [...this.sessions.values()].find((session) => session.ids.includes(id));
  }

  anybodyHere(): boolean {
    return [...this.sessions.values()].some(isHere);
  }

  // --- The other computer ---

  connectTo(abroad: Computer): void {
    this.abroad = abroad;
    this.keys.load(abroad.lines());
  }

  share(session: Session, on: boolean): void {
    if ((session.shared === true) === on) return;
    session.shared = on;
    session.sharedAt = on ? Date.now() : undefined;
    session.parted = undefined;
    this.save();
    this.abroad?.tick();
  }

  /** Those that may be seen there. */
  /** Nobody shares with the other computer any more. Each one that did is told, also if it only comes back later. */
  part(): void {
    this.joined(); // Who has left agent-comms needs to hear nothing.
    const all = [...this.sessions.values()].filter(({ shared }) => shared);
    for (const session of all) {
      session.shared = session.sharedAt = undefined;
      session.parted = true;
    }
    if (all.length > 0) this.save();
    for (const session of all) this.tellParted(session);
  }

  tellParted(session: Session): void {
    if (!session.parted || !hearsNews(session)) return;
    for (const one of session.tools) one.send({ type: "session.parted" });
    session.parted = undefined;
    this.save();
  }

  joined(): Shown[] {
    let changed = false;
    for (const session of this.sessions.values())
      if (session.shared && session.ids.some((id) => leftAt(id) > (session.sharedAt ?? 0))) {
        session.shared = session.sharedAt = undefined;
        changed = true;
      }
    if (changed) this.save();
    return [...this.sessions.values()].filter((s) => s.shared).map((s) => this.shown(s));
  }

  private shown(session: Session): Shown {
    const state = isHere(session) ? (session.state ?? "idle") : "away";
    return { id: session.address, name: this.nameOf(session), state };
  }

  /** Those over there, only for a session that has joined. */
  others(asking: Session): Frame {
    const other = asking.shared ? this.abroad?.view() : undefined;
    return other ? { other } : {};
  }

  /** A message from there. Whether a session exists that hasn't joined is nobody's business there. */
  take(message: Frame, to: string): Frame | undefined {
    const session = this.sessions.get(to);
    if (!session?.shared) return { text: "There is no such session on the other computer." };
    const from = (message.from as { id: string }).id;
    const end = this.limits.end(from, to);
    if (end !== undefined) {
      this.log.fault("message.limit", { from, to });
      return { code: "limit", end, text: "Too many messages in an hour." };
    }
    const key = String(message.message);
    this.outbox.add(key, this.now(), message, to);
    this.limits.add(from, to);
    this.log.write("message", { message: key, from, to, size: String(message.text).length });
    this.deliver(session);
    return undefined;
  }

  taken(): string[] {
    return this.outbox
      .all()
      .map(({ key }) => key)
      .filter(isOther);
  }

  /** The end of a message to there: as the answer to `message.send`, or later as `message.state`. */
  endedThere(by: string, message: string, end: Frame): boolean {
    this.log.write("message.end", { message, state: String(end.state) });
    return this.tell(by, message, end);
  }

  /** Whether anybody was there to hear it. */
  private tell(by: string, message: string, end: Frame): boolean {
    const waiting = this.waiting.get(message);
    this.waiting.delete(message);
    const tools = this.sessions.get(by)?.tools ?? new Set();
    if (waiting) for (const answer of waiting.answers) answer(end);
    else for (const one of tools) one.send({ type: "message.state", message, ...end });
    return waiting ? tools.size > 0 : hearsNews({ tools });
  }

  who(asking: Session): Frame[] {
    return [...this.sessions.values()].map((session) => ({
      id: session.address,
      name: this.nameOf(session),
      program: session.program,
      state: isHere(session) ? (session.state ?? "idle") : "away",
      receives: watcherOf(session, "watch.messages") !== undefined,
      ...(session === asking ? { self: true } : {}),
      ...(session.shared ? { shared: true } : {}),
    }));
  }

  /** Sends to each receiver by itself. `answer` gets the results once it is known what became of them. */
  send(from: Session, frame: Frame, answer: (results: Frame[]) => void): void {
    const to = frame.to;
    if (!Array.isArray(to) || to.length === 0 || !to.every((t) => typeof t === "string"))
      throw new Refusal("bad-frame", '"to" must be a list of session ids or names.');
    if (to.length > MOST_RECEIVERS)
      throw new Refusal("bad-frame", `"to" may have ${MOST_RECEIVERS} entries at most.`);
    const content = text(frame, "text");
    // Only a hint for the receiver, so the message goes on without it if it is nothing that could be a number.
    const { answers: about } = frame;
    const isNumber = typeof about === "string" && about !== "" && about.length <= 500;
    const answers = isNumber ? { answers: about } : {};
    // Each different text is looked up once, and in the end each entry gets its result.
    const receivers = [...new Set(to as string[])];
    const results = new Map<string, Frame>();
    const add = (names: string[], result: Frame) => {
      for (const name of names) results.set(name, { to: name, ...result });
      if (results.size === receivers.length) answer(to.map((name) => results.get(name) as Frame));
    };
    const key = frame.key === undefined ? undefined : name(frame, "key");
    const before = key === undefined ? [] : this.keys.of(from.address, key);
    const again = (wanted: string, { message, to, uuid }: Known) => {
      const receiver = this.describe(to, wanted);
      this.whenKnown(message, ({ to: _, ...end }) =>
        add([wanted], { message, uuid, ...end, ...receiver }),
      );
    };
    // A name that was sent to with this key goes to the same session, whoever has the name now.
    const isKnown = (wanted: string) => before.find(({ sent }) => sent.names.includes(wanted));
    const away = this.shortlyAway(receivers.filter((wanted) => !isKnown(wanted)));
    // A name and an id can mean the same session, and it gets the message only once.
    const entries = new Map<{ address: string }, string[]>();
    for (const wanted of receivers) {
      const found =
        isKnown(wanted) ??
        (isOther(wanted) ? this.findThere(from, wanted) : this.find(wanted, away));
      if (typeof found === "string") add([wanted], { state: "refused", text: found });
      else if ("message" in found) again(wanted, found);
      else if (entries.has(found)) entries.get(found)?.push(wanted);
      else entries.set(found, [wanted]);
    }
    entries.forEach((names, found) => {
      const same = before.find((known) => known.to === found.address);
      if (same) return names.forEach((wanted) => again(wanted, same));
      const receiver = this.describe(found.address);
      const end = this.limits.end(from.address, found.address);
      if (end !== undefined) {
        this.log.fault("message.limit", { from: from.address, to: found.address });
        const text = "Too many messages in an hour.";
        return add(names, { state: "refused", code: "limit", end, text, ...receiver });
      }
      const sent = key === undefined ? undefined : { from: from.address, key, names };
      const { message, uuid } = this.queue(from, found, content, answers, sent);
      this.waiting.set(message, {
        until: this.now() + HAND_OVER_MS,
        answers: [({ to: _, ...end }) => add(names, { message, uuid, ...end, ...receiver })],
      });
      if (!isSession(found)) {
        this.abroad?.deliver();
        if (!this.abroad?.view()?.here) this.answerWaiting(message);
      } else if (watcherOf(found, "watch.messages")) this.deliver(found);
      else this.answerWaiting(message);
    });
  }

  /** Whether a message here has this identifier. */
  hasUuid(uuid: string): boolean {
    return this.outbox.all().some(({ frame }) => frame.uuid === uuid) || this.keys.hasUuid(uuid);
  }

  /** For a repeat: together with the first answer if that is still open, else at once. */
  private whenKnown(message: string, answer: (end: Frame) => void): void {
    const waiting = this.waiting.get(message);
    if (waiting) waiting.answers.push(answer);
    else
      answer(
        this.abroad?.endOf(message) ?? {
          state: this.outbox.get(message) ? "waiting" : "handed-over",
        },
      );
  }

  private queue(
    from: Session,
    to: { address: string },
    content: string,
    answers: Frame,
    sent?: Sent,
  ): { message: string; uuid: string } {
    this.count += 1;
    const message = `m-${this.boot.slice(2)}-${this.count}`;
    // The hub says who sent it. What the sender claims about itself does not count.
    const sender = { id: from.address, name: this.nameOf(from), kind: "agent" };
    const at = this.now();
    const uuid = randomUUID();
    const frame = { type: "message", message, uuid, from: sender, at, text: content, ...answers };
    if (size(frame) > MAX_FRAME - 1024)
      throw new Refusal("too-large", "A message may have 1 MiB at most.");
    if (isSession(to)) this.outbox.add(message, at, frame, to.address, sent);
    else
      this.abroad?.queue(
        { message, uuid },
        this.shown(from),
        to.address,
        content,
        answers.answers,
        sent,
      );
    this.limits.add(from.address, to.address);
    if (sent) this.keys.add({ message, uuid, at, to: to.address, sent });
    this.log.write("message", {
      message,
      from: from.address,
      to: to.address,
      size: content.length,
    });
    return { message, uuid };
  }

  /**
   * Those of these names that will be back in a moment, for example after a restart of the hub. Without
   * them, a message would go to another session with that name, which is worse than a refused one. If it
   * can't be found out in time, they count.
   */
  private shortlyAway(names: string[]): Set<Session> {
    const all = [...this.sessions.values()];
    const away = names
      .filter((name) => !this.sessions.has(name))
      .map((name) => all.filter((s) => this.nameOf(s) === name))
      .flatMap((known) => (known.length > 1 ? known.filter((s) => this.hasJustGone(s)) : []));
    const counts = new Set(away);
    // One by one: with several numbers in one call, `ps` on a Mac takes ten times as long.
    const end = performance.now() + PS_MS;
    for (const session of counts) {
      if (this.now() < this.noPsUntil) break;
      const start = startOf(session.pid, Math.max(1, end - performance.now()));
      // The system uses numbers again: one that started after the session was last seen is another process.
      if (start !== undefined && start > session.seenAt) counts.delete(session);
      if (performance.now() >= end) this.noPsUntil = this.now() + PS_PAUSE_MS;
    }
    return counts;
  }

  private hasJustGone(session: Session): boolean {
    const since = Math.max(session.seenAt, this.startedAt);
    if (isHere(session) || this.now() - since >= SHORTLY_AWAY_MS || !runs(session.pid))
      return false;
    // The process is connected under another id, so this is an earlier entry of the same session.
    const isSame = (s: Session) =>
      isHere(s) && s.pid === session.pid && s.program === CLAUDE && session.program === CLAUDE;
    return ![...this.sessions.values()].some(isSame);
  }

  /** Who gets a message, and who else has that name. `called` is for one that is no longer known. */
  private describe(id: string, called = id): Frame {
    if (isOther(id)) return { session: { id, name: this.abroad?.nameOf(id) ?? id } };
    const session = this.sessions.get(id);
    const name = session ? this.nameOf(session) : called;
    const others = [...this.sessions.values()]
      .filter((s) => s !== session && this.nameOf(s) === name)
      .map((s) => s.address);
    return { session: { id, name }, ...(others.length > 0 && { others }) };
  }

  /** Only by its number: the same name can be on both computers. */
  private findThere(from: Session, wanted: string): { address: string } | string {
    if (!from.shared)
      return this.abroad?.whyNobody() ?? "This session hasn't joined for the other computer.";
    return this.abroad?.whyNot(wanted) ?? { address: wanted };
  }

  /** The session, or the reason why there is none. */
  private find(wanted: string, away: Set<Session>): Session | string {
    const direct = this.sessions.get(wanted);
    if (direct) return direct;
    const all = [...this.sessions.values()];
    const known = all.filter((s) => this.nameOf(s) === wanted);
    // One that has ended doesn't make the name of its successor ambiguous.
    const here = known.filter((s) => isHere(s) || away.has(s));
    const named = here.length > 0 ? here : known;
    if (named.length === 1) return named[0] as Session;
    if (named.length > 1)
      return `Several sessions have this name. Use an id: ${named.map((s) => s.address).join(", ")}.`;
    const part = wanted.toLowerCase();
    const similar = all
      .map((s) => this.nameOf(s))
      .filter((n) => n.toLowerCase().includes(part) || part.includes(n.toLowerCase()))
      .slice(0, 5);
    return `No such session.${similar.length ? ` Similar: ${similar.join(", ")}.` : ""}`;
  }

  deliver(session: Session): void {
    const watch = watcherOf(session, "watch.messages");
    if (watch) this.outbox.deliver(watch, (frame) => watch.send(frame), session.address);
  }

  confirm(session: Session, message: string): void {
    if (this.outbox.get(message)?.to !== session.address) return;
    const item = this.outbox.confirm(message);
    if (item) this.report(item, "handed-over");
  }

  /** The end of a message: as the answer to `message.send`, or later as `message.state`. */
  private report(item: Item, state: "handed-over" | "expired"): void {
    this.log.write("message.end", { message: item.key, state });
    const { id } = item.frame.from as { id: string };
    if (isOther(id)) this.abroad?.reportEnd(item.key, { state });
    else this.tell(id, item.key, { to: item.to, uuid: item.frame.uuid, state });
  }

  private answerWaiting(message: string): void {
    const waiting = this.waiting.get(message);
    this.waiting.delete(message);
    // `stored`: it is on the other computer, and nobody has read it yet.
    const end = this.abroad?.endOf(message) ?? { state: "waiting" };
    waiting?.answers.forEach((answer) => answer(end));
  }

  tick(): void {
    for (const [message, { until }] of this.waiting)
      if (this.now() >= until) this.answerWaiting(message);
  }
}
