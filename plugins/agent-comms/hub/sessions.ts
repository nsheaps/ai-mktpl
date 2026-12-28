// The sessions on this Mac: who is there, and messages between them.
import { createHash } from "node:crypto";
import { type Frame, isObject, name, optionalText, Refusal, size, text, whole } from "./frames";
import { MAX_FRAME } from "./frames";
import type { LinesFile } from "./lines-file";
import type { Log } from "./log";
import { type Item, Outbox } from "./outbox";
import { startOf } from "./started";

/** A connection of a session, as far as this file needs it. */
export interface Connection {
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
}

export interface Context {
  used: number;
  size: number;
  /** There the session compacts it by itself. */
  compactsAt?: number;
}

export const MESSAGE_WAITS_MS = 24 * 60 * 60 * 1000;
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

export class Sessions {
  private sessions = new Map<string, Session>();
  private outbox: Outbox;
  private waiting = new Map<
    string,
    { from: string; answer?: (state: string) => void; until: number }
  >();
  private count = 0;
  private readonly startedAt: number;
  private noPsUntil = 0;

  constructor(
    private readonly file: LinesFile,
    private readonly messages: LinesFile,
    private readonly now: () => number,
    private readonly log: Log,
    private readonly boot: string,
  ) {
    this.startedAt = now();
    for (const line of file.read()) this.restore(line);
    this.outbox = new Outbox(messages);
    this.outbox.load(messages.read());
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
      tools: new Set(),
      watchers: [],
    });
  }

  /** Rewrites both files without what is over, and forgets sessions that have been away for a day. */
  tidy(): void {
    for (const item of this.outbox.expire(this.now() - MESSAGE_WAITS_MS))
      this.report(item, "expired");
    for (const session of this.sessions.values()) {
      if (isHere(session)) session.seenAt = this.now();
      else if (session.seenAt < this.now() - MESSAGE_WAITS_MS)
        this.sessions.delete(session.address);
    }
    this.save();
    this.messages.replace(this.outbox.lines());
  }

  private save(): void {
    this.file.replace(
      [...this.sessions.values()].map(({ address, ids, pid, title, cwd, program, seenAt }) => ({
        address,
        ids,
        pid,
        title,
        cwd,
        program,
        seenAt,
      })),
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

  who(asking: Session): Frame[] {
    return [...this.sessions.values()].map((session) => ({
      id: session.address,
      name: this.nameOf(session),
      program: session.program,
      state: isHere(session) ? (session.state ?? "idle") : "away",
      receives: watcherOf(session, "watch.messages") !== undefined,
      ...(session === asking ? { self: true } : {}),
    }));
  }

  /** Sends to each receiver by itself. `answer` gets the results once it is known what became of them. */
  send(from: Session, frame: Frame, answer: (results: Frame[]) => void): void {
    const to = frame.to;
    if (!Array.isArray(to) || to.length === 0 || !to.every((t) => typeof t === "string"))
      throw new Refusal("bad-frame", '"to" must be a list of session ids or names.');
    const content = text(frame, "text");
    const results: Frame[] = [];
    const receivers = [...new Set(to as string[])];
    const add = (index: number, result: Frame) => {
      results[index] = result;
      if (Object.keys(results).length === receivers.length) answer(results);
    };
    const away = this.shortlyAway(receivers);
    receivers.forEach((wanted, index) => {
      const found = this.find(wanted, away);
      if (typeof found === "string")
        return add(index, { to: wanted, state: "refused", text: found });
      const message = this.queue(from, found, content);
      this.waiting.set(message, {
        from: from.address,
        until: this.now() + HAND_OVER_MS,
        answer: (state) => add(index, { to: wanted, message, state }),
      });
      if (watcherOf(found, "watch.messages")) this.deliver(found);
      else this.answerWaiting(message);
    });
  }

  private queue(from: Session, to: Session, content: string): string {
    this.count += 1;
    const message = `m-${this.boot.slice(2)}-${this.count}`;
    // The hub says who sent it. What the sender claims about itself does not count.
    const sender = { id: from.address, name: this.nameOf(from), kind: "agent" };
    const frame = { type: "message", message, from: sender, at: this.now(), text: content };
    if (size(frame) > MAX_FRAME - 1024)
      throw new Refusal("too-large", "A message may have 1 MiB at most.");
    this.outbox.add(message, this.now(), frame, to.address);
    this.log.write("message", {
      message,
      from: from.address,
      to: to.address,
      size: content.length,
    });
    return message;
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
    const waiting = this.waiting.get(item.key);
    this.waiting.delete(item.key);
    if (waiting?.answer) return waiting.answer(state);
    const sender = this.sessions.get((item.frame.from as { id: string }).id);
    const frame = { type: "message.state", message: item.key, to: item.to, state };
    for (const tools of sender?.tools ?? []) tools.send(frame);
  }

  private answerWaiting(message: string): void {
    const waiting = this.waiting.get(message);
    this.waiting.delete(message);
    waiting?.answer?.("waiting");
  }

  tick(): void {
    for (const [message, { until }] of this.waiting)
      if (this.now() >= until) this.answerWaiting(message);
  }
}
