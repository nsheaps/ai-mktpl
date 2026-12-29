/** One session's part in a call: opening, coming back, replies, state and tasks. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanCode, codeFromCommand, codeIsLongEnough, newCode } from "./code.ts";
import { HubClient, HubError, type Frame } from "./hub-client.ts";
import type { CodeSource, LocalPage } from "./page.ts";
import type { SessionLog } from "./session-log.ts";
import {
  alive,
  append,
  callToResume,
  canRead,
  DAY_MS,
  otherWithCode,
  readAll,
  sessionFile,
  Tail,
  type Ev,
} from "./store.ts";
import { foldTasks, patch, tasksForHub } from "./tasks.ts";
import { VERSION } from "./version.ts";

export type Settings = { envCode?: string; quiet?: boolean; codeCommand?: string; voice?: string };
/** The hub did not say no, it only didn't answer. */
const isSlowness = (e: unknown) =>
  e instanceof HubError && ["timeout", "connection-lost", "not-connected"].includes(e.code);
/** The session whose code this one has inherited is only being restarted. */
const isAway = (e: unknown) => e instanceof HubError && e.code === "busy" && !!e.frame?.wait;
const AWAY =
  "The code of this session was inherited from one that is just being restarted, so its call isn't taken away. If that session isn't back within two minutes, the call opens here by itself. To move it here now, use call_open with the code.";
/** The link can't start, for example because its packages are missing. The hub's text says what helps. */
const isNoLink = (e: unknown) => e instanceof HubError && e.code === "no-link";
const NO_LINK_MS = Number(process.env.AGENT_VOICE_NO_LINK_MS) || 10_000;
/** Each try starts the link and writes into the hub's log. So it is soon while the user may be running the setup, then rarer. */
export const noLinkPause = (sinceMs: number) => (sinceMs < 10 * 60_000 ? 1 : 6) * NO_LINK_MS;

/** The hub's refusal, and the same found out afterwards with a hub that doesn't know `only` yet. */
const isOther = (e: unknown) => e instanceof HubError && e.code === "other-call";
const OTHER =
  "The code in the setting belongs to another call than the one you were in, so nothing was opened. Ask for the right code in the chat, and use call_open with it";

const UNKNOWN =
  "It isn't known whether this session was in a call before, so nothing was opened. If there was one, ask for its code in the chat and use call_open with it. Asked once more without a code, call_open makes a new call.";

/** States after which nothing more is heard of a reply. */
const OVER = ["heard", "cut", "failed", "withdrawn", "shown"];

/** `why`: the link can't start, so the call isn't open yet. */
export type OpenResult = {
  call: string;
  read: number;
  made?: string;
  /** Where the code comes from, if it wasn't made for this call. */
  fixed?: CodeSource;
  why?: string;
};

export class Call {
  id?: string;
  here?: boolean;
  mic?: string;
  private code?: string;
  /**
   * The call this session is in, or was in before a restart. No other is opened in its place, unless somebody
   * names a code: the user would be left alone in theirs, and nobody would notice.
   */
  private only?: string;
  private voice: string;
  /** The session wants to be in the call, whatever the connection is doing. */
  private wanted = false;
  /** `call.open` was answered on the present connection. */
  private inCall = false;
  /** The hub did not answer in time, and the agent was told so. */
  private slow = false;
  /** Why the hub refused, until a tool has said it. */
  private failure?: Error;
  /** The agent was told that nobody knows whether there was a call. */
  private toldUnknown = false;
  /** The code comes from the environment, so perhaps from another session. */
  private auto = false;
  private away?: Timer;
  /** Why the link can't start, as long as it can't. The session has been told. */
  private noLink?: string;
  private noLinkSince = 0;
  /** Where `code` comes from. */
  private source?: CodeSource | "made";
  /** The page wasn't ready, so the user has the new code but no link. */
  private isLinkLate = false;
  /** `open` is waiting and tells the agent itself. */
  private asked = false;
  private lastRead = 0;
  /** The last reply that is to be heard, and how the latest ones ended. */
  private lastReply?: string;
  private readonly over = new Map<string, string>();
  /** The hub's report on who is there, which follows each `call.open`, has not come yet. */
  private opening = false;
  private sessionId = "";
  /** The session's own file was read, under the right id. It says whether a call was open before a restart. */
  private looked = false;
  /** The start has given up before the hook reported, and nothing was opened since. */
  private late = false;
  private readonly began = Date.now();
  private sentState = "";
  private sentTasks = "";
  private taskFile?: Tail;
  /** When the session's file was last told whether the call is open. */
  private notedAt = 0;
  private taskEvents: Ev[] = [];
  readonly hub: HubClient;

  constructor(
    readonly log: SessionLog,
    private readonly settings: Settings,
  ) {
    this.voice = settings.voice || "default";
    this.hub = new HubClient({
      role: "session",
      version: VERSION,
      startHub: true,
      session: () => log.info(),
      onFrame: (f) => this.frame(f),
      onReady: () => this.connected(),
      onDown: () => {
        this.inCall = false;
        this.here = this.mic = undefined;
      },
      onRefused: () =>
        this.note(
          "agent-voice and agent-comms don't fit together. One needs an update; write that in the chat.",
        ),
    });
  }

  /** At the start of the session: into the call from before a restart, or the one from the environment. */
  async start() {
    await this.untilStarted();
    if (this.wanted) return; // the agent was faster
    if (!this.wasInCall()) {
      this.code = this.envCode();
      if (!this.code) return void (this.late = !this.log.started);
      this.auto = true;
    }
    this.goIn();
  }

  /** The hook has reported after all: only now is it known which conversation this is, and which call it had. */
  private startLate() {
    if (!this.late || !this.log.started) return;
    this.late = false;
    if (this.wasInCall()) this.goIn();
  }

  private goIn() {
    this.wanted = true;
    this.remember(true);
    this.hub.start(); // connected() does the rest, however long it takes
  }

  private async untilStarted() {
    this.log.update();
    for (let i = 0; i < 30 && !this.log.started; i++) {
      await Bun.sleep(100);
      this.log.update();
    }
  }

  /** Whether this session was in a call before a restart. Then it goes back into that one and no other. */
  private wasInCall(): boolean {
    this.sessionId = this.log.id;
    this.looked = this.log.started;
    const last = callToResume(this.log.id);
    if (!last) return false;
    if (last.voice) this.voice = last.voice;
    if (last.call) this.only = String(last.call);
    return true;
  }

  /** Not known for a code that the hub still had after a restart, unless it's the variable's. */
  private codeSource() {
    const { envCode } = this.settings;
    const isVariable = envCode && this.code && cleanCode(envCode) === cleanCode(this.code);
    return isVariable ? "variable" : this.source;
  }

  /** The code from the environment, unless it was inherited from a session that is in its call. */
  private envCode(): string | undefined {
    const { envCode } = this.settings;
    return envCode && !otherWithCode(this.log.claude, this.log.id) ? envCode : undefined;
  }

  /**
   * A code that the user hasn't said. With the variable, the command isn't asked: it gives the same code, and an
   * inherited one is not to be used.
   */
  private async ownCode(): Promise<string | undefined> {
    const { envCode, codeCommand } = this.settings;
    this.auto = !!envCode;
    if (envCode) return this.envCode();
    return codeCommand ? await codeFromCommand(codeCommand) : undefined;
  }

  /** Opens the call for the agent. Returns nothing if the hub is slow: then it goes on trying. */
  async open(o: { code?: string; voice?: string }): Promise<OpenResult | undefined> {
    if (o.code && !codeIsLongEnough(o.code)) {
      throw new Error(
        "The code needs at least 12 letters and digits, such as three words with a digit each.",
      );
    }
    if (this.wanted && o.code && cleanCode(o.code) !== cleanCode(this.code ?? "")) await this.end();
    // The start hook can be slower than the agent, and a new code would leave the user alone in the old call.
    this.log.update();
    // After /resume it's another conversation, which may have had a call.
    if (this.sessionId !== this.log.id) this.looked = false;
    if (!o.code && !this.wanted && !this.looked) {
      await this.untilStarted();
      if (!this.wanted && !this.looked) this.wanted = this.log.started && this.wasInCall();
    }
    if (o.voice) this.voice = o.voice;
    let before = this.wanted;
    let isNew = false;
    if (o.code) {
      this.code = o.code;
      this.source = "chat";
      this.auto = false;
      this.only = undefined;
    } else if (!this.wanted) {
      const code = await this.ownCode().catch((e) => {
        if (!this.wanted) throw e;
        return undefined;
      });
      // A command can take a minute. If a call was opened meanwhile, such as with the user's code, it stays.
      if (this.wanted) before = true;
      else if (code) {
        this.code = code;
        this.source = "command";
      } else {
        // A new call would leave the user alone in theirs, so first the agent is told what became of it.
        this.tellFailure();
        const isKnown = this.log.started && canRead(sessionFile(this.log.id));
        if (!isKnown && !this.toldUnknown) {
          this.toldUnknown = true;
          throw new Error(UNKNOWN);
        }
        this.code = newCode();
        this.source = "made";
        isNew = true;
        this.auto = false;
        this.only = undefined;
      }
    }
    this.wanted = true;
    this.late = false;
    this.failure = undefined;
    clearTimeout(this.away);
    this.away = this.noLink = undefined;
    this.asked = true;
    if (this.hub.ready) {
      this.inCall = false;
      void this.connected().catch(() => this.hub.again());
    } else this.hub.start();
    await this.until(() => this.inCall || !!this.failure || !!this.away || !this.wanted, 8000);
    this.asked = false;
    this.tellFailure();
    if (!this.wanted) throw new Error("The call was left before it was open.");
    // A new code is told once, and again only as long as its link is missing.
    let source = this.codeSource();
    if (source === "made" && !isNew && !this.isLinkLate) source = undefined;
    const about = source === "made" ? { made: this.code } : source ? { fixed: source } : {};
    if (this.noLink) return { call: "", read: 0, why: this.noLink, ...about };
    if (this.away) throw new Error(AWAY);
    // A call that was already on its way goes on trying, however long the hub takes to start.
    if (!this.inCall && !this.hub.everReady && !before) {
      this.wanted = false;
      this.hub.stop();
      throw new Error("agent-comms can't be reached. Is that plugin loaded in this session?");
    }
    if (this.inCall) return { call: this.id!, read: this.lastRead, ...about };
    this.slow = true;
    this.remember(true);
    return source ? { call: "", read: 0, ...about } : undefined;
  }

  /** Once: after that, whoever asks again without a code gets a new call. */
  private tellFailure() {
    const { failure } = this;
    this.failure = undefined;
    if (failure) throw failure;
  }

  private async openNow(code: string | undefined) {
    this.log.update(); // the name and id of the session as they are now
    this.opening = true;
    const ok = await this.hub.request({
      type: "call.open",
      ...(code ? { code } : {}),
      // The hub then takes the call from nobody.
      ...(code && this.auto ? { auto: true } : {}),
      ...(this.only ? { only: this.only } : {}),
      voice: this.voice,
      // No name: the hub then uses the session's title, which follows when it changes.
      // Until the user clicks, types or unmutes, the hub lets nothing be heard.
      ...(this.settings.quiet ? { quiet: true } : {}),
    });
    if (!this.wanted) return;
    if (this.only && ok.call !== this.only) {
      await this.hub.request({ type: "call.close", call: ok.call });
      this.here = this.mic = undefined;
      this.opening = false;
      throw new HubError("other-call", "This code belongs to another call.");
    }
    this.code = code ?? (typeof ok.code === "string" ? ok.code : undefined);
    if (this.id !== String(ok.call)) {
      // Entries count anew in each call, so e-1 of the last one says nothing about e-1 of this one.
      this.over.clear();
      this.lastReply = undefined;
    }
    this.id = this.only = String(ok.call);
    this.lastRead = Number(ok.read ?? 0);
    this.inCall = true;
    this.auto = false; // from now on it is this session's own call
    this.remember(true);
    this.sentState = this.sentTasks = "";
    this.sync();
    if (this.slow) this.note("The background process answers again, and the call is open.");
    this.slow = false;
    if (this.noLink) this.note("The link works now, and the call is open.");
    this.noLink = undefined;
  }

  /** With the code in memory; else with what the hub still knows, the environment, the command. */
  private async openAgain() {
    if (this.code) return this.openNow(this.code);
    try {
      return await this.openNow(undefined);
    } catch (e) {
      if (isSlowness(e) || isNoLink(e)) throw e;
    }
    // A command can take a minute, and meanwhile the user may have named a code in the chat.
    const isSettled = () => !!this.code || this.inCall || !this.wanted;
    const code = await this.ownCode().catch((e) => {
      if (!isSettled()) throw e;
      return undefined;
    });
    if (isSettled()) return;
    if (code) {
      this.source = "command";
      return this.openNow(code);
    }
    throw new Error("its code is not known any more");
  }

  /**
   * Leaves the call, but only when the last reply is over: a goodbye has no sound yet right after it
   * was taken, and the hub withdraws what still waits. Returns how that reply ended.
   */
  async end(ms = 60_000): Promise<{ last?: string } | undefined> {
    if (!this.wanted) return;
    const reply = this.lastReply;
    if (reply && this.here !== false) {
      await this.until(() => this.over.has(reply) || !this.wanted || this.here === false, ms);
    }
    const last = reply ? this.over.get(reply) : undefined;
    this.lastReply = undefined;
    if (!this.wanted) return {};
    const call = this.id;
    this.wanted = this.inCall = this.slow = false;
    this.code = this.source = this.only = this.noLink = undefined;
    this.remember(false);
    try {
      await this.hub.request({ type: "call.close", call }, 3000);
    } catch {
      // The hub notices by the connection.
    }
    this.hub.stop();
    return { last };
  }

  /** Puts the page out of the call. False if there was none. */
  async putOut(): Promise<boolean> {
    if (!this.isOpen()) throw new Error("No call is open.");
    const answer = await this.hub.request({ type: "page.put-out", call: this.id });
    return answer.out === true;
  }

  /**
   * The page that the hub serves on this computer. Nothing from an older hub, which refuses at once.
   * Right after its start the page needs some seconds, and the link is given out only this once. The
   * hub gives up after 10 s and then says why, so this waits a little longer.
   */
  async localPage(): Promise<LocalPage | undefined> {
    this.isLinkLate = false;
    try {
      const { address, taken } = await this.hub.request({ type: "page.where" }, 12_000);
      return { address, taken };
    } catch (e) {
      if (!(e instanceof HubError)) throw e;
      // It may run later, and then the user should get the link after all.
      if (e.code === "no-page") {
        this.isLinkLate = true;
        return { text: e.message };
      }
      if (isSlowness(e)) return { isLate: (this.isLinkLate = true) };
    }
  }

  isOpen() {
    return this.wanted && !this.away;
  }

  /**
   * Says something. If the hub dies in between, the same reply is sent again with the same key, and
   * the hub sees to it that it is said once.
   */
  async answer(o: { read: number; text: string; spoken?: string }, ms = 30_000): Promise<Frame> {
    this.log.write({ ev: "read", seq: o.read, call: this.id });
    const began = Date.now();
    const until = began + ms;
    const key = randomUUID();
    for (;;) {
      if (!this.wanted) throw new Error("No call is open. Open one with call_open.");
      if (await this.until(() => this.inCall || !this.wanted, Math.max(0, until - Date.now()))) {
        if (!this.wanted) continue;
        try {
          const ok = await this.hub.request({
            type: "say",
            call: this.id,
            key,
            read: o.read,
            text: o.text,
            // Empty means: say nothing. Left out, the hub would read the text aloud.
            ...(o.spoken === undefined ? {} : { spoken: o.spoken }),
          });
          const aloud = !ok.nobody && !ok.quiet && o.spoken !== "";
          if (aloud) this.lastReply = String(ok.entry);
          this.log.write({ ev: "said", seq: ok.seq, ms: Date.now() - began });
          return ok;
        } catch (e) {
          if (!isSlowness(e)) throw e;
        }
      }
      if (Date.now() >= until) {
        throw new Error(
          "The hub did not confirm the reply, so it is not known whether it is said.",
        );
      }
      await Bun.sleep(100);
    }
  }

  /** Which version each part has, as the hub knows it. */
  versions?: Frame;

  /** Is the user talking now? Nothing if that isn't known, as with a hub that can't say it yet. */
  async talking(): Promise<string | undefined> {
    this.versions = undefined;
    if (!this.inCall) return;
    try {
      const f = await this.hub.request({ type: "call.status", call: this.id }, 2000);
      this.versions = f.versions;
      if (f.talking === true) return "yes";
      if (f.talking !== false) return;
      const since = Number(f.quietSince);
      if (!since) return "no";
      return `no, quiet for ${Math.max(0, Math.round((Date.now() - since) / 1000))} s`;
    } catch {
      return;
    }
  }

  async history(before: string | undefined, limit: number): Promise<Frame> {
    if (!this.wanted) throw new Error("No call is open. Open one with call_open.");
    if (!(await this.until(() => this.inCall, 10_000)))
      throw new Error("The hub can't be reached.");
    return this.hub.request({
      type: "history.get",
      call: this.id,
      limit,
      ...(before ? { before } : {}),
    });
  }

  /** One entry with its whole text, or nothing. The hub hands out only portions, newest first. */
  async entry(id: string): Promise<any> {
    let before: string | undefined;
    for (let i = 0; i < 50; i++) {
      const f = await this.history(before, 100);
      const entries: any[] = Array.isArray(f.entries) ? f.entries : [];
      const found = entries.find((e) => e.id === id);
      if (found) return found;
      if (!f.more || !entries.length) return;
      before = entries[0].id;
    }
  }

  /** The words with these numbers, oldest first. */
  async words(from: number, through: number): Promise<any[]> {
    const found: any[] = [];
    let before: string | undefined;
    for (let i = 0; i < 50; i++) {
      const f = await this.history(before, 100);
      const entries: any[] = Array.isArray(f.entries) ? f.entries : [];
      const here = entries.filter((e) => e.kind === "words" && e.seq >= from && e.seq <= through);
      found.unshift(...here);
      // Words that were recognised late stand further up than their number says, hence one portion more.
      const past = !here.length && entries.some((e) => e.seq < from);
      if (past || !f.more || !entries.length) break;
      before = entries[0].id;
    }
    return found.sort((a, b) => a.seq - b.seq);
  }

  /** The session was given the whole text of these words. */
  gaveWhole(seq: unknown) {
    if (Number.isInteger(seq)) this.log.write({ ev: "whole", seq: Number(seq), call: this.id });
  }

  changeTasks(tasks: unknown[], replace: boolean) {
    const file = sessionFile(this.log.id);
    const changes = tasks.map(patch).filter((t) => t !== undefined);
    if (replace) append(file, { ev: "tasks.clear" });
    for (const task of changes) append(file, { ev: "task", task });
    this.sync();
    return { changed: changes.length, ignored: tasks.length - changes.length };
  }

  /** Sends state and tasks if they changed. Called regularly. */
  sync() {
    this.startLate();
    if (this.wanted && this.sessionId !== this.log.id) {
      // After /clear or /resume the conversation has another id; the call goes on in it.
      if (this.sessionId) append(sessionFile(this.sessionId), { ev: "call", open: false });
      this.remember(true);
    }
    if (!this.inCall) return;
    // A call can stay open for weeks, and a restart counts from the last note.
    if (Date.now() - this.notedAt > DAY_MS) this.remember(true);
    const { state, model, effort, context } = this.log;
    const now = {
      state,
      title: this.log.name(),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      // `null`, or the hub would keep the number from before compacting.
      context: context ?? null,
    };
    const s = JSON.stringify(now);
    if (s !== this.sentState && this.hub.send({ type: "session.state", ...now }))
      this.sentState = s;
    if (this.taskFile?.file !== sessionFile(this.log.id)) {
      this.taskFile = new Tail(sessionFile(this.log.id));
      this.taskEvents = [];
      this.sentTasks = "";
    }
    const news = this.taskFile.read();
    if (!news.length && this.sentTasks) return;
    this.taskEvents.push(...news);
    const list = tasksForHub(foldTasks(this.taskEvents), this.log.name());
    const t = JSON.stringify(list);
    if (t !== this.sentTasks && this.hub.send({ type: "tasks.set", ...list })) this.sentTasks = t;
  }

  /** What the agent has to know about how it is heard. */
  warnings(): string[] {
    this.log.update(); // the watcher may have started or ended just now
    const out: string[] = [];
    if (this.wanted && !this.log.watcher && Date.now() - this.began < 90_000) {
      // On a busy Mac, Claude Code took up to 19 s to start the monitor.
      out.push(
        "The watcher of this plugin is still starting. What the user says arrives after that.",
      );
    } else if (this.wanted && !alive(this.log.watcher)) {
      out.push(
        "Warning: the watcher of this plugin is not running, so what the user says does NOT reach you by itself. " +
          "Write that in the chat, and read new words with call_history. A restart of the session brings it back.",
      );
    }
    return out;
  }

  /** Text for the session, printed by the watcher. */
  note(text: string) {
    this.log.write({ ev: "note", text });
  }

  private remember(open: boolean, inSession = true) {
    // For the sessions that inherit the variable from this one.
    const auto = this.settings.envCode ? { auto: true } : {};
    // Not in the call yet, and perhaps it isn't this session's: then it must not keep the owner out.
    // `away`: the hub has said so. The start hook then doesn't speak of a call.
    const away = this.away ? { away: true } : {};
    const pending = open && this.auto && !this.inCall ? { pending: true, ...away } : {};
    this.log.write({
      ev: "call",
      open,
      ...(this.id ? { call: this.id } : {}),
      ...auto,
      ...pending,
    });
    this.sessionId = this.log.id;
    if (!inSession || "pending" in pending) return;
    const about = open ? { voice: this.voice, ...(this.only ? { call: this.only } : {}) } : {};
    this.notedAt = Date.now();
    append(sessionFile(this.log.id), { ev: "call", open, pid: process.pid, ...about });
  }

  private async connected() {
    clearTimeout(this.away);
    const wasAway = !!this.away;
    this.away = undefined;
    const main = join(import.meta.dir, "..", "speech", "main.ts");
    if (existsSync(main)) {
      // Bun would fetch a missing package by itself while it runs.
      const command = [process.execPath, "--no-install", main];
      try {
        await this.hub.request({ type: "part.start", part: "speech", command, version: VERSION });
      } catch (e) {
        // The page shows that speech is missing. Text still works.
        if (!this.hub.ready) throw e;
      }
    }
    if (!this.wanted || this.inCall) return;
    try {
      await this.openAgain();
    } catch (e) {
      if (!this.wanted) return; // left meanwhile
      const later = (ms: number) =>
        setTimeout(() => {
          if (this.hub.ready) void this.connected().catch(() => this.hub.again());
        }, ms);
      if (isNoLink(e)) {
        const isFirst = !this.noLink;
        if (isFirst) this.noLinkSince = Date.now();
        this.noLink = (e as Error).message;
        this.away = later(noLinkPause(Date.now() - this.noLinkSince));
        if (isFirst) this.remember(true); // a line each time would fill the file
        if (isFirst && !this.asked)
          this.note(
            `The call isn't open yet. ${this.noLink} This session goes back into it by itself as soon as that works, so don't ask for a code.`,
          );
        return;
      }
      if (isAway(e)) {
        this.away = later(3000);
        if (wasAway) return;
        this.remember(true);
        this.note(AWAY);
        return;
      }
      if (isSlowness(e)) {
        if (!this.slow) {
          this.note(
            "The call's background process is slow, so the call isn't open yet. It is tried again until it works; nothing the user says is lost.",
          );
        }
        this.slow = true;
        throw e; // the connection is made anew, after a pause that grows
      }
      this.wanted = false;
      if (isOther(e)) {
        this.failure = new Error(`${OTHER}.`);
        this.code = this.source = undefined;
        this.remember(false, false); // the next start looks for the same call again
        return this.note(`The call could not be opened. ${OTHER}.`);
      }
      this.failure = e as Error;
      // Which call it was isn't forgotten, so the next start still opens no other one.
      this.remember(false, !this.only);
      this.note(
        `The call could not be opened: ${(e as Error).message}. Use call_open, with the code if it stands in this conversation, or ask for it in the chat.`,
      );
    }
  }

  private frame(f: Frame) {
    // The watcher may connect after the hub has sent these, so it gets them through the file.
    if (f.type === "user.here") {
      this.here = !!f.here;
      // The one right after `call.open` only says how things are. Any other without `back` means that
      // the user has just pressed to join.
      const joined = this.here && f.back === false && !this.opening;
      this.opening = false;
      this.log.write({
        ev: "here",
        here: this.here,
        ...(joined ? { joined, name: this.log.name(), read: this.lastRead } : {}),
      });
    }
    if (f.type === "user.mic") {
      this.mic = String(f.mic);
      this.log.write({ ev: "mic", mic: this.mic });
    }
    if (f.type === "call.lost" && f.call === this.id) {
      this.wanted = this.inCall = false;
      this.code = this.source = this.only = undefined;
      this.note("Another session has taken over the call. The user no longer hears you.");
      // It may be this same session, resumed before this process has ended. Then its file is not ours.
      const last = readAll(sessionFile(this.log.id)).findLast((e) => e.ev === "call");
      this.remember(false, !last?.pid || last.pid === process.pid);
    }
    if (f.type === "reply.state" && OVER.includes(f.state)) {
      this.over.set(String(f.entry), f.state);
      if (this.over.size > 100) this.over.delete(this.over.keys().next().value!);
    }
    if (f.type === "reply.state" && f.state === "failed") {
      this.note(
        "A reply of yours was not spoken: the user's page was away, or no sound could be made. " +
          "Its text is in the transcript. Don't repeat it unless the user asks.",
      );
    }
  }

  private async until(ready: () => boolean, ms: number) {
    const end = Date.now() + ms;
    while (!ready()) {
      if (Date.now() >= end) return false;
      await Bun.sleep(25);
    }
    return true;
  }
}
