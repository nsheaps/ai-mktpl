// The hub: takes connections on a socket that only the user's account can reach, and passes every frame to
// whoever it concerns. What becomes of a call is in call.ts, messages between sessions are in sessions.ts.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type Around, Call, leftOutOf, tasksOf, whoIs } from "./call";
import { callId, clean } from "./code";
import { prepare } from "./folder";
import {
  encode,
  type ErrorCode,
  type Frame,
  isObject,
  Lines,
  MAX_FRAME,
  name,
  optionalText,
  Refusal,
  text,
  whole,
} from "./frames";
import { Computer } from "./computer";
import { newestOnDisk } from "./history";
import { Hung } from "./hung";
import { Limits, most } from "./limits";
import { LinesFile } from "./lines-file";
import { lock } from "./lock";
import { LISTEN_MS, listenMs } from "./listen";
import { Log } from "./log";
import type { OnePassword } from "./one-password";
import { OwnPage } from "./own-page";
import { type PartName, Parts } from "./parts";
import { FINISHED_MS, PAGE_AWAY_MS } from "./rule";
import { hearsNews, type Session, Sessions, type Watcher, type WatchRole } from "./sessions";
import { Sound } from "./sound";
import { type OwnVersion, type Version, versionOf } from "./versions";

export const KEEP_CALL_MS = 30 * 24 * 60 * 60 * 1000;
export const IDLE_MS = 10 * 60 * 1000;
const CALL_ID = /^c-[0-9a-f]{16}$/;
/** What this hub can do beyond the first version, by the names of the interfaces. */
const CAN = ["message.key"];
const TIDY_MS = 60 * 60 * 1000;
/** A connection that takes nothing for so many bytes is closed, so that it can't fill the memory. */
const MOST_WAITING_BYTES = 64 * 1024 * 1024;
/** macOS allows no longer path for a socket. */
const LONGEST_SOCKET_PATH = 103;

type Role = "session" | WatchRole | "hook" | "link" | "speech" | "restart" | "status";

/** What each role may send. Everything with a page comes from whoever has the code, so that list is short. */
const ALLOWED: Record<Role, string[]> = {
  session: [
    "part.start",
    "call.open",
    "call.close",
    "call.status",
    "page.put-out",
    "page.where",
    "say",
    "session.state",
    "tasks.set",
    "history.add",
    "history.get",
    "message.send",
    "session.share",
    "computer.from",
    "who",
  ],
  watch: ["ack", "restart.told"],
  "watch.messages": ["ack"],
  hook: ["session.state", "tasks.set", "who"],
  link: [
    "page.join",
    "page.leave",
    "page.gone",
    "audio",
    "mic",
    "played",
    "page.note",
    "here",
    "typed",
    "history.get",
    "task.comment",
    "computer.here",
    "computer.got",
    "computer.how",
  ],
  speech: [
    "heard.sound",
    "heard.live",
    "heard.final",
    "heard.nothing",
    "audio.done",
    "say.audio",
    "say.failed",
    "speech.state",
  ],
  restart: ["restart.begin", "restart.back", "restart.cancel"],
  /** The user's program for the other computer. */
  status: ["computer.status"],
};
/** These don't belong to one session. */
const WITHOUT_SESSION: Role[] = ["link", "speech", "restart", "status"];
const KNOWN = new Set(Object.values(ALLOWED).flat());

/** So many characters of the name of an engine or a voice are passed on. */
const MOST_NAME = 100;

interface PartState {
  down: boolean;
  text?: string;
}

/** Where a fault happened. Its text is left out, since it could contain words, and the folders before the hub's too. */
export const placeOf = (error: unknown): string | undefined =>
  error instanceof Error ? /.*(\/hub\/[^)\n]*)/.exec(framesOf(error))?.[1]?.trim() : undefined;

/** The stack without the text of the error, which can have several lines. */
const framesOf = ({ stack = "" }: Error): string =>
  stack
    .split("\n")
    .filter((line) => /^\s+at .*:\d+\)?$/.test(line))
    .join("\n");

/** Only the session side of agent-comms sends these. */
const FROM_COMMS = ["who", "message.send", "session.share", "computer.from"];

class Connection {
  /** What it said in `hello`. */
  version: Version = {};
  role?: Role;
  session?: Session;
  /** It passes on news about messages. Of the two plugins of one session, only agent-comms does. */
  messages = false;
  closed = false;
  /** While a frame is being worked on that takes time, the ones after it wait, so that the order holds. */
  busy: Promise<void> | undefined;
  waiting: Frame[] = [];

  constructor(
    readonly socket: Socket,
    private readonly log: Log,
  ) {}

  send(frame: Frame): void {
    if (this.closed) return;
    const line = encode(frame);
    if (Buffer.byteLength(line) > MAX_FRAME)
      return this.log.write("too-large", { type: String(frame.type) });
    this.socket.write(line);
    if (this.socket.writableLength > MOST_WAITING_BYTES) {
      this.log.write("too-slow", { role: this.role });
      this.socket.destroy();
    }
  }

  answer(frame: Frame, fields: Frame): void {
    if (frame.id === undefined) return;
    this.send({
      type: "ok",
      re: frame.id,
      ...(frame.page === undefined ? {} : { page: frame.page }),
      ...fields,
    });
  }

  refuse(frame: Frame, code: ErrorCode, reason: string, fields: Frame = {}): void {
    const re = frame.id === undefined ? {} : { re: frame.id };
    const page = frame.page === undefined ? {} : { page: frame.page };
    this.send({ type: "error", ...re, ...page, code, text: reason, ...fields });
  }
}

export interface Options {
  folder: string;
  version: string;
  /** The build this hub belongs to, as far as that is known. */
  built?: OwnVersion;
  now?: () => number;
  /** In place of `FINISHED_MS`. 0: words go to the session at once. */
  finishedMs?: number;
  /** In place of `LISTEN_MS`: minutes, as the user has written them. */
  listenMinutes?: string;
  /** In place of `BETWEEN` and `TO_ONE`, as the user has written them. */
  messagesBetween?: string;
  messagesToOne?: string;
  onePassword?: OnePassword;
  /** Command of the link, or nothing to run without one. */
  link?: string[];
  /** Command of the page on this computer, or nothing to run without one. */
  page?: string[];
  /** Called after the hub has ended by itself. */
  ended?: () => void;
}

export class Hub {
  readonly boot = `b-${randomBytes(4).toString("hex")}`;
  private readonly now: () => number;
  private readonly log: Log;
  private readonly sessions: Sessions;
  private readonly sound = new Sound();
  private readonly parts: Parts;
  private readonly ownPage?: OwnPage;
  private readonly calls = new Map<string, Call>();
  /** Codes are here and nowhere else. */
  private readonly codes = new Map<string, string>();
  private readonly connections = new Set<Connection>();
  private link?: Connection;
  private speech?: Connection;
  /** What the speech process has said about its two parts. */
  private hearing: PartState = { down: false };
  /** What speech works with at the moment, as far as it says so. */
  private with: { engine?: string; voice?: string } = {};
  private voice: PartState = { down: false };
  private server?: Server;
  private readonly startedAt: number;
  private usedAt: number;
  private tidiedAt: number;
  private readonly hung: Hung;
  /** When speech last sent anything. */
  private speechAt = 0;
  private readonly around: Around;
  private readonly computer: Computer;

  /** Returns nothing if another hub is running already. */
  static async start(options: Options): Promise<Hub | undefined> {
    const { folder } = options;
    prepare(folder);
    if (!lock(join(folder, "run", "hub.lock"))) return undefined;
    const hub = new Hub(options);
    await hub.listen();
    hub.ownPage?.start();
    return hub;
  }

  private constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.startedAt = this.usedAt = this.tidiedAt = this.now();
    this.hung = new Hung(this.startedAt);
    const { folder } = options;
    this.log = new Log(join(folder, "log", "hub.log"), this.now);
    this.sessions = new Sessions(
      new LinesFile(join(folder, "sessions.jsonl")),
      new LinesFile(join(folder, "messages.jsonl")),
      this.now,
      this.log,
      this.boot,
      this.limits(),
    );
    this.parts = new Parts(folder, this.now, this.log, () => this.showAll());
    if (options.page)
      this.ownPage = new OwnPage(options.page, this.log, (code) => this.hasCode(code));
    this.computer = this.toComputer(folder);
    this.sessions.connectTo(this.computer);
    const { listenMinutes } = options;
    const listen = listenMinutes === undefined ? undefined : listenMs(listenMinutes);
    if (listenMinutes !== undefined && listen === undefined)
      this.log.write("setting.invalid", { setting: "AGENT_COMMS_LISTEN_MINUTES" });
    this.around = {
      now: this.now,
      finishedMs: options.finishedMs ?? FINISHED_MS,
      listenMs: listen ?? LISTEN_MS,
      log: this.log,
      sound: this.sound,
      sessions: this.sessions,
      version: { ...options.built, version: options.version },
      toPage: (page, call, frame) => this.link?.send({ ...frame, page, call }),
      toSpeech: (frame) => this.speech?.send(frame),
      hasSpeech: () => this.speech !== undefined,
      isHearingDown: () => this.speech !== undefined && this.hearing.down,
      isVoiceDown: () => (this.speech ? this.voice.down : !this.parts.isStarting("speech")),
      speechWith: () => (this.speech ? this.with : {}),
      speechText: () =>
        [...new Set([this.hearing.text, this.voice.text])].filter(Boolean).join(" ") || undefined,
      speech: () => {
        if (this.speech) return this.hearing.down || this.voice.down ? "down" : "ready";
        return this.parts.isStarting("speech") ? "starting" : "down";
      },
    };
    this.log.write("hub.start", {
      boot: this.boot,
      version: options.version,
      listenMinutes: this.around.listenMs / 60_000,
    });
    this.tidy();
  }

  private listen(): Promise<void> {
    const path = join(this.options.folder, "run", "hub.sock");
    if (Buffer.byteLength(path) > LONGEST_SOCKET_PATH)
      throw new Error(`The path of the socket is too long: ${path}`);
    // The lock is ours, so a socket that is still there belongs to a hub that was killed.
    rmSync(path, { force: true });
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        chmodSync(path, 0o600);
        resolve();
      });
    });
  }

  // --- Connections ---

  private accept(socket: Socket): void {
    const connection = new Connection(socket, this.log);
    this.connections.add(connection);
    const lines = new Lines(
      (line) => this.line(connection, line),
      () => connection.refuse({}, "too-large", "A frame may have 1 MiB at most."),
    );
    socket.on("data", (chunk) => lines.push(chunk as Buffer));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.gone(connection));
  }

  private line(connection: Connection, line: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return connection.refuse({}, "bad-frame", "This is not JSON.");
    }
    if (!isObject(frame) || typeof frame.type !== "string")
      return connection.refuse({}, "bad-frame", 'A frame is an object with a "type".');
    if (connection.busy) connection.waiting.push(frame);
    else this.take(connection, frame);
  }

  private take(connection: Connection, frame: Frame): void {
    if (connection.closed) return;
    const failed = (error: unknown) => {
      if (error instanceof Refusal) {
        if (error.code === "bad-frame")
          this.log.fault("bad-frame", { type: String(frame.type).slice(0, 40) });
        return connection.refuse(frame, error.code, error.message, error.fields);
      }
      // A fault of the hub. Only its place is logged, since its text could contain words.
      this.log.fault("fault", { type: String(frame.type).slice(0, 40), place: placeOf(error) });
      connection.refuse(frame, "bad-frame", "The hub could not work on this frame.");
    };
    try {
      const work = this.handle(connection, frame);
      if (!work) return;
      connection.busy = work.catch(failed).then(() => {
        connection.busy = undefined;
        while (!connection.busy && connection.waiting.length > 0)
          this.take(connection, connection.waiting.shift() as Frame);
      });
    } catch (error) {
      failed(error);
    }
  }

  private handle(connection: Connection, frame: Frame): Promise<void> | void {
    if (frame.v !== 1) {
      connection.refuse(frame, "version", "This hub speaks format 1.");
      connection.socket.end();
      return;
    }
    if (!connection.role) return this.hello(connection, frame);
    const type = frame.type as string;
    if (!ALLOWED[connection.role].includes(type)) {
      if (KNOWN.has(type))
        throw new Refusal("bad-frame", `"${type}" is not for the role ${connection.role}.`);
      return this.seen(connection, frame);
    }
    if (frame.group !== undefined && frame.group !== "main")
      throw new Refusal("bad-frame", "There is no such group.");
    if (connection.role === "link") return this.fromLink(connection, frame, type);
    if (connection.role === "status") return connection.answer(frame, this.computer.status());
    if (connection.role === "speech") return this.fromSpeech(frame, type);
    if (connection.role === "restart") return this.restart(connection, frame, type);
    if (type === "restart.told") {
      for (const call of this.calls.values())
        if (call.session === connection.session) call.restart.told(frame.restart);
      return;
    }
    if (connection.role === "watch") return this.confirmWords(connection.session as Session, frame);
    if (connection.role === "watch.messages")
      return this.sessions.confirm(connection.session as Session, name(frame, "message"));
    return this.fromSession(connection, connection.session as Session, frame, type);
  }

  /** Unknown frames are ignored, but a `ping` shows that the page is alive. */
  private seen(connection: Connection, frame: Frame): void {
    if (connection.role === "link") this.touch(frame);
  }

  private hello(connection: Connection, frame: Frame): void {
    if (frame.type !== "hello") throw new Refusal("bad-frame", 'The first frame must be "hello".');
    const role = text(frame, "role") as Role;
    if (!Object.hasOwn(ALLOWED, role)) throw new Refusal("bad-frame", "There is no such role.");
    if (!WITHOUT_SESSION.includes(role)) connection.session = this.sessions.hello(frame);
    connection.role = role;
    connection.messages = isObject(frame.session) && frame.session.messages === true;
    connection.version = versionOf(frame);
    this.log.write("hello", {
      role,
      session: connection.session?.address,
      version: String(frame.version).slice(0, 20),
    });
    connection.answer(frame, {
      hub: this.options.version,
      boot: this.boot,
      can: CAN,
      ...(connection.session ? { session: connection.session.address } : {}),
    });
    const { session } = connection;
    if (session && role === "session") {
      // What the process before was doing says nothing about this one.
      if (session.tools.size === 0) session.state = undefined;
      session.tools.add(connection);
      this.tellNews(session);
    }
    if (session && (role === "watch" || role === "watch.messages"))
      this.watchHere(session, { connection, role });
    if (role === "link") this.linkHere(connection);
    if (role === "speech") this.speechHere(connection);
    for (const call of this.calls.values()) call.show();
  }

  /** What it hasn't heard yet, if somebody is there who passes it on. */
  private tellNews(session: Session): void {
    if (!hearsNews(session)) return;
    this.computer.isBack(session.address);
    this.sessions.tellParted(session);
  }

  private gone(connection: Connection): void {
    connection.closed = true;
    this.connections.delete(connection);
    const { session } = connection;
    if (session) {
      session.seenAt = this.now();
      if (session.tools.delete(connection) && session.tools.size === 0)
        for (const call of this.calls.values()) if (call.isWith(session)) call.sessionGone();
      const left = session.watchers.length;
      session.watchers = session.watchers.filter((w) => w.connection !== connection);
      // The watcher before it gets what this one has not confirmed.
      if (session.watchers.length < left) this.deliverAll(session);
    }
    for (const call of this.calls.values()) call.restart.askerGone(connection);
    if (this.link === connection) {
      this.link = undefined;
      this.parts.connected("link", false);
      this.computer.linked(false);
      for (const call of this.calls.values()) call.leave();
    }
    if (this.speech === connection) {
      this.speech = undefined;
      this.parts.connected("speech", false);
      for (const call of this.calls.values()) call.speechGone();
      this.showAll();
    }
  }

  // --- Sessions ---

  private watchHere(session: Session, watcher: Watcher): void {
    session.watchers.push(watcher);
    this.deliverAll(session);
  }

  private deliverAll(session: Session): void {
    this.sessions.deliver(session);
    for (const call of this.calls.values()) if (call.session === session) call.deliver();
  }

  private confirmWords(session: Session, frame: Frame): void {
    const seq = whole(frame, "seq");
    const id = optionalText(frame, "call");
    for (const call of this.calls.values())
      if (call.session === session && (id === undefined || id === call.id)) call.confirm(seq);
  }

  private fromSession(
    connection: Connection,
    session: Session,
    frame: Frame,
    type: string,
  ): Promise<void> | void {
    // agent-voice sends none of these. So it is agent-comms, from before it said so in `hello`.
    if (!connection.messages && FROM_COMMS.includes(type)) {
      connection.messages = true;
      this.tellNews(session);
    }
    switch (type) {
      case "call.open":
        return this.openCall(connection, session, frame);
      case "call.close":
        this.callOf(session, frame).close();
        return connection.answer(frame, {});
      case "call.status":
        return connection.answer(frame, this.statusOf(this.callOf(session, frame)));
      case "page.put-out":
        return connection.answer(frame, { out: this.callOf(session, frame).putOut() });
      case "page.where":
        // Not waited for: the frames after it go on.
        return void this.pageWhere(connection, frame);
      case "say": {
        const call = this.callOf(session, frame);
        const answer = call.say(frame);
        connection.answer(frame, answer);
        return call.said(answer.entry as string);
      }
      case "history.get":
        return connection.answer(frame, this.callOf(session, frame).portion(frame, "session"));
      case "history.add":
        this.callOf(session, frame).addHistory(frame);
        return connection.answer(frame, {});
      case "session.state":
        this.sessions.setState(session, frame);
        connection.answer(frame, {});
        return this.showAll();
      case "tasks.set":
        Object.assign(session, { tasks: tasksOf(frame), leftOut: leftOutOf(frame) });
        connection.answer(frame, {});
        for (const call of this.calls.values()) if (call.isWith(session)) call.showTasks();
        return;
      case "message.send":
        return this.sessions.send(session, frame, (results) =>
          connection.answer(frame, { results }),
        );
      case "who":
        return connection.answer(frame, {
          sessions: this.sessions.who(session),
          ...this.sessions.others(session),
          computer: { ...this.computer.status(), joined: session.shared === true },
        });
      case "session.share":
        this.sessions.share(session, frame.on === true);
        if (frame.on === true) void this.computer.again();
        return connection.answer(frame, {});
      case "computer.from":
        // Not `busy`: 1Password can take two minutes, and the session's other frames go on.
        return void this.computer.from(frame).then(
          () => connection.answer(frame, this.computer.status()),
          (error: Error) =>
            error instanceof Refusal
              ? connection.refuse(frame, error.code, error.message)
              : connection.refuse(frame, "unknown", "The setting could not be stored."),
        );
      case "part.start":
        return this.startPart(connection, frame);
    }
  }

  private async pageWhere(connection: Connection, frame: Frame): Promise<void> {
    const at = (await this.ownPage?.where()) ?? { text: "This hub has no page of its own." };
    if ("address" in at) connection.answer(frame, at);
    else connection.refuse(frame, "no-page", at.text);
  }

  private hasCode(code: string): boolean {
    const wanted = clean(code);
    return wanted !== "" && [...this.codes.values()].some((one) => clean(one) === wanted);
  }

  private statusOf(call: Call): Frame {
    const link = this.link?.version;
    const versions = { hub: this.around.version, ...(link ? { link } : {}), ...call.versions };
    return { ...call.status(), versions };
  }

  private callOf(session: Session, frame: Frame): Call {
    const id = optionalText(frame, "call");
    const call = [...this.calls.values()].find(
      (c) => c.isWith(session) && (id === undefined || c.id === id),
    );
    if (!call) throw new Refusal("no-call", "No call is open.");
    return call;
  }

  private async openCall(connection: Connection, session: Session, frame: Frame): Promise<void> {
    const given = optionalText(frame, "code");
    const voice = optionalText(frame, "voice");
    const shownName = optionalText(frame, "name");
    const only = optionalText(frame, "only");
    // First of all: without the link nobody can join, and the session should hear why.
    if (this.options.link) this.parts.want("link", this.options.link, this.link !== undefined);
    const why = await this.parts.whyNot("link");
    if (why !== undefined) throw new Refusal("no-link", why);
    const id = given === undefined ? this.freeCall(session, only) : await callId(given);
    if (connection.closed) return;
    // Before the call is made and the link hears of it: an empty call would look as if all were well.
    if (only !== undefined && id !== only)
      throw new Refusal("other-call", "This code belongs to another call.");
    const code = given ?? (this.codes.get(id) as string);
    const call =
      this.calls.get(id) ?? new Call(id, join(this.options.folder, "calls", id), this.around);
    this.calls.set(id, call); // also if it is refused now: two of them would write the same files
    if (frame.auto === true) call.refuseInherited(session);
    this.codes.set(id, code);
    call.versions.session = connection.version;
    const answer = call.open(session, voice, shownName, frame.quiet === true);
    connection.answer(frame, { ...answer, ...(given === undefined ? { code } : {}) });
    this.link?.send({ type: "link.listen", code, call: id });
    call.opened();
  }

  /** The call that a session gets without a code: its own one, else the only one that no session has. */
  private freeCall(session: Session, only: string | undefined): string {
    const open = [...this.calls.values()].filter(
      ({ id }) => this.codes.has(id) && (only === undefined || id === only),
    );
    const own = open.find((call) => call.session === session);
    if (own) return own.id;
    const free = open.filter((call) => !call.session || !call.isWith(call.session));
    if (free.length !== 1) throw new Refusal("no-call", "The hub has no code for this call.");
    return (free[0] as Call).id;
  }

  private startPart(connection: Connection, frame: Frame): void {
    if (frame.part !== "speech") throw new Refusal("bad-frame", 'Only "speech" can be started.');
    const { command } = frame;
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      !command.every((c) => typeof c === "string")
    )
      throw new Refusal("bad-frame", '"command" must be a list of texts.');
    this.parts.want("speech", command as string[], this.speech !== undefined);
    connection.answer(frame, {});
    this.showAll();
  }

  // --- A planned restart of a session ---

  /** From a program that isn't the session. The answer can take minutes. */
  private restart(connection: Connection, frame: Frame, type: string): void {
    const calls = [...this.calls.values()];
    const reply = (answer: Frame) => connection.answer(frame, answer);
    if (type === "restart.begin") {
      const session = this.sessions.withId(name(frame, "session"));
      // Only what the session itself has said since the hub started counts.
      if (!session || session.tools.size === 0)
        throw new Refusal("unknown", "The hub hasn't seen this session.");
      const call = calls.find((c) => c.isWith(session));
      if (!call) throw new Refusal("no-call", "This session is in no call.");
      const isNumber = typeof frame.said === "number";
      const why = isNumber ? call.whyNoOrder(whole(frame, "said")) : undefined;
      if (why) return reply({ state: "not-now", why: `${why}; ask the user` });
      return call.restart.begin(whoIs(session), connection, reply, isNumber || frame.said === true);
    }
    const id = name(frame, "restart");
    const call = calls.find((c) => c.restart.knows(id));
    if (!call) throw new Refusal("unknown", "The hub doesn't know this restart.");
    if (type === "restart.cancel") return reply(call.restart.cancel(id, frame.notEnded === true));
    call.restart.back(id, connection, reply);
  }

  // --- The link and the pages behind it ---

  private linkHere(connection: Connection): void {
    this.replace(this.link, connection);
    this.link = connection;
    this.parts.connected("link", true);
    for (const [call, code] of this.codes) connection.send({ type: "link.listen", code, call });
    this.computer.linked(true);
  }

  private replace(old: Connection | undefined, connection?: Connection): void {
    if (!old || old === connection) return;
    old.send({ type: "replaced" });
    this.gone(old);
    old.socket.end();
  }

  /**
   * The call of the page that a frame comes from. The link says in `call` whose code the page has proved, so
   * nobody reaches another call by knowing the id of a page in it.
   */
  private touch(frame: Frame): Call | undefined {
    const call = this.callOfPage(frame.page);
    if (!call?.page || (frame.call !== undefined && frame.call !== call.id)) return undefined;
    // Without it, only a single call can be meant. The link itself reports a lost page by its id alone.
    if (frame.call === undefined && frame.type !== "page.gone" && this.calls.size > 1)
      return undefined;
    call.page.seenAt = this.now();
    return call;
  }

  private callOfPage(page: unknown): Call | undefined {
    return [...this.calls.values()].find((call) => call.page?.id === page);
  }

  private fromLink(connection: Connection, frame: Frame, type: string): void {
    if (type.startsWith("computer.")) return this.computer.fromLink(frame);
    const page = name(frame, "page");
    if (type === "page.join")
      try {
        return this.pageJoins(connection, frame, page);
      } catch (error) {
        if (error instanceof Refusal) {
          const { code, fields } = error;
          const { version = "unknown" } = versionOf(frame);
          this.log.fromOutside("page.refused", { page, code, why: fields.why as string, version });
        }
        throw error;
      }
    const call = this.touch(frame);
    if (!call) {
      if (type === "page.gone" || type === "page.leave") return;
      throw new Refusal("no-call", "This page has not joined.");
    }
    switch (type) {
      case "page.leave":
      case "page.gone":
        call.leave(frame.reload === true, type === "page.leave");
        return connection.answer(frame, {});
      case "audio":
        return call.audio(frame);
      case "mic":
        return call.mic(frame);
      case "played":
        return call.played(frame);
      case "typed":
        return connection.answer(frame, call.typed(frame, page));
      case "page.note":
        return call.pageNote(frame, page);
      case "here":
        return call.here();
      case "history.get":
        return connection.answer(frame, call.portion(frame, "page"));
      case "task.comment":
        return connection.answer(frame, call.comment(frame, page));
    }
  }

  private pageJoins(connection: Connection, frame: Frame, page: string): void {
    const call = this.callForPage(frame);
    if (call.isSameJoin(frame, page)) {
      connection.answer(frame, call.joinedAgain());
      return call.joined(true);
    }
    // A page is in one call at a time.
    const before = this.callOfPage(page);
    if (before && before !== call) before.leaveFor(call.id);
    connection.answer(frame, call.join(frame, page));
    this.sound.forget((stream) => this.calls.get(stream.call)?.page?.stream === stream.id);
    return call.joined();
  }

  private callForPage(frame: Frame): Call {
    const id = optionalText(frame, "call");
    const open = [...this.calls.values()].filter((call) => this.codes.has(call.id));
    const call =
      id === undefined ? (open.length === 1 ? open[0] : undefined) : open.find((c) => c.id === id);
    if (call) return call;
    // After a restart of the hub a page can be back before its session. The link has checked the code before.
    const folder = join(this.options.folder, "calls", id ?? "");
    if (
      !id ||
      !CALL_ID.test(id) ||
      !existsSync(folder) ||
      // No session has opened it since the start, so whoever had it was gone by then.
      this.now() - this.startedAt > Math.max(PAGE_AWAY_MS, this.around.listenMs)
    )
      throw new Refusal("no-call", "No such call is open.");
    const known = this.calls.get(id) ?? new Call(id, folder, this.around);
    this.calls.set(id, known);
    return known;
  }

  // --- Speech ---

  private speechHere(connection: Connection): void {
    this.replace(this.speech, connection);
    this.speech = connection;
    this.speechAt = this.now();
    this.hearing = this.voice = { down: false };
    this.with = {};
    this.parts.connected("speech", true);
    for (const stream of this.sound.unsettled()) {
      if (stream.held) connection.send({ type: "mic", stream: stream.id, open: true, held: true });
      for (const { frame } of stream.frames) connection.send(frame);
      if (!stream.open) connection.send({ type: "mic", stream: stream.id, open: false });
    }
    for (const call of this.calls.values()) call.speechHere();
  }

  private fromSpeech(frame: Frame, type: string): void {
    this.speechAt = this.now();
    if (type === "speech.state") {
      const said = optionalText(frame, "text")?.slice(0, 500);
      const state = { down: text(frame, "state") === "down", ...(said ? { text: said } : {}) };
      const part = optionalText(frame, "part");
      const now = () => JSON.stringify([this.hearing, this.voice, this.with]);
      const before = now();
      // Left out means that nothing has changed about it, since each part of speech reports for itself.
      const engine = optionalText(frame, "engine")?.slice(0, MOST_NAME);
      const voice = optionalText(frame, "voice")?.slice(0, MOST_NAME);
      this.with = { ...this.with, ...(engine ? { engine } : {}), ...(voice ? { voice } : {}) };
      if (part !== "voice") this.hearing = state;
      if (part !== "hearing") this.voice = state;
      // Speech repeats its state while it works, to show that it is alive. Only a change is news.
      if (now() === before) return;
      this.log.write("speech.state", { hearing: !this.hearing.down, voice: !this.voice.down });
      return this.showAll();
    }
    if (type.startsWith("say.")) {
      const call = [...this.calls.values()].find((c) => c.isMaking(frame.entry));
      return call?.made(frame);
    }
    // A stream that this hub doesn't know: the page sends that sound again after it has joined.
    const stream = this.sound.get(frame.stream);
    const call = stream && this.calls.get(stream.call);
    if (!stream || !call) return;
    if (type === "audio.done") return call.settle(stream, whole(frame, "through"));
    return call.heard(frame, stream);
  }

  // --- Time ---

  private showAll(): void {
    for (const call of this.calls.values()) call.show();
  }

  /** To be called a few times in a second. A fault in here, such as a full disk, must not end the hub. */
  tick(): void {
    try {
      this.work();
    } catch (error) {
      this.log.fault("fault", { type: "tick", place: placeOf(error) });
    }
  }

  /** The last thing before the process ends because of a fault. */
  died(error: unknown): void {
    this.log.write("hub.died", { place: placeOf(error) });
  }

  private work(): void {
    // Read once, so that a tick that takes long doesn't count as time in which nobody was there.
    const now = this.now();
    const { speech, link } = this.hung.tick(now, {
      ...(this.speech ? { speechAt: this.speechAt } : {}),
      soundWaits: this.sound.unsettled().some((stream) => stream.frames.length > 0),
      pagesAt: this.link
        ? [...this.calls.values()].flatMap((call) => (call.page ? [call.page.seenAt] : []))
        : [],
    });
    // It is told that it was replaced, so that it ends by itself if it ever wakes up.
    if (speech && !this.parts.replace("speech")) this.replace(this.speech);
    if (link && !this.parts.replace("link")) this.replace(this.link);
    this.parts.tick(this.calls.size > 0 || this.computer.isOpen);
    this.sessions.tick();
    this.computer.tick();
    for (const call of this.calls.values()) {
      call.tick();
      if (now - call.usedAt >= IDLE_MS) this.closeCall(call);
    }
    if (this.now() - this.tidiedAt >= TIDY_MS) this.tidy();
    const used = this.sessions.anybodyHere() || [...this.calls.values()].some((call) => call.page);
    if (used) this.usedAt = this.now();
    else if (now - this.usedAt >= IDLE_MS) void this.end("idle").then(this.options.ended);
  }

  /** Nobody has been in the call for ten minutes: its code is forgotten, its history stays. */
  private closeCall(call: Call): void {
    this.link?.send({ type: "link.stop", call: call.id });
    this.calls.delete(call.id);
    this.codes.delete(call.id);
  }

  /** How many messages may go between sessions. A setting that is no such number is noted and not used. */
  private toComputer(folder: string): Computer {
    const { sessions } = this;
    return new Computer(
      join(folder, "computer.json"),
      new LinesFile(join(folder, "computer-out.jsonl")),
      new LinesFile(join(folder, "computer-in.jsonl")),
      this.now,
      this.log,
      this.boot,
      {
        toLink: (frame) => this.link?.send(frame),
        wantLink: () => {
          const { link } = this.options;
          if (link) this.parts.want("link", link, this.link !== undefined);
        },
        noLink: () => this.parts.cantStart("link"),
        part: () => sessions.part(),
        joined: () => sessions.joined(),
        take: (message, to) => sessions.take(message, to),
        hasUuid: (uuid) => sessions.hasUuid(uuid),
        taken: () => sessions.taken(),
        ended: (by, message, end) => sessions.endedThere(by, message, end),
      },
      this.options.onePassword,
    );
  }

  private limits(): Limits {
    const read = (setting: string, value: string | undefined) => {
      const limit = value === undefined ? undefined : most(value);
      if (value !== undefined && limit === undefined)
        this.log.write("setting.invalid", { setting });
      return limit;
    };
    const { messagesBetween, messagesToOne } = this.options;
    return new Limits(
      this.now,
      read("AGENT_COMMS_MESSAGES_BETWEEN", messagesBetween),
      read("AGENT_COMMS_MESSAGES_TO_ONE", messagesToOne),
    );
  }

  /**
   * Deletes what is too old: calls 30 days after their last use, messages after one day, lines of the log after seven.
   * In a call that is open, what still waits for the session has an end of its own: `KEEP_WAITING_MS`.
   */
  private tidy(): void {
    this.tidiedAt = this.now();
    this.log.clean();
    this.sessions.tidy();
    this.computer.tidy();
    const folder = join(this.options.folder, "calls");
    const before = this.now() - KEEP_CALL_MS;
    for (const id of readdirSync(folder)) {
      const open = this.calls.get(id);
      if (open) {
        open.expire();
        continue;
      }
      if (!CALL_ID.test(id) || newestOnDisk(join(folder, id)) >= before) continue;
      rmSync(join(folder, id), { recursive: true });
      this.log.write("call.deleted", { call: id });
    }
  }

  private ending?: Promise<void>;

  /** A second call waits for the same end. */
  end(why: string): Promise<void> {
    this.ending ??= this.endOnce(why);
    return this.ending;
  }

  private async endOnce(why: string): Promise<void> {
    this.log.write("hub.end", { why });
    this.ownPage?.end();
    const partsEnded = this.parts.end();
    const closed = new Promise((resolve) => this.server?.close(resolve));
    for (const { socket } of this.connections) socket.destroy();
    await Promise.all([closed, partsEnded]);
  }

  /** For tests: who is connected. */
  isConnected(part: PartName): boolean {
    return (part === "link" ? this.link : this.speech) !== undefined;
  }
}
