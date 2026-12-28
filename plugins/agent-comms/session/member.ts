/**
 * Decides whether this session takes part, and keeps its connection to the hub. The watcher obeys: it
 * reads `in` and `out` in the process file.
 */
import { safeId } from "./format.ts";
import { HubClient, type Frame } from "./hub-client.ts";
import type { SessionLog } from "./session-log.ts";
import { alive, hasLeft, markLeft, unmarkLeft } from "./store.ts";
import { VERSION } from "./version.ts";

export type Settings = { join?: string; worker: boolean };
/** Why the session is not in. `soon`: that can change by itself in a moment. */
type Out = { text: string; soon?: boolean; fixed?: boolean };

/** So long the SessionStart hook has to report, which knows the session's real id. */
const HOOK_MS = 5000;
/** Claude Code starts the monitor later than the tools: 12 seconds were seen with real sessions. */
const MONITOR_MS = Number(process.env.AGENT_COMMS_MONITOR_MS) || 30_000;
export const CONNECT_MS = 500;

const OFF: Out = {
  text: "This session is not in agent-comms, because it was started with AGENT_COMMS_JOIN=0. Only the user can change that, by starting it without.",
  fixed: true,
};
const WORKER: Out = {
  text: "This session is not in agent-comms, because it is a worker, started so that it joins no group. Workers talk to the session that started them. Only the user can change that, by starting it with AGENT_COMMS_JOIN=1.",
  fixed: true,
};
const LEFT: Out = {
  text: "This session is not in agent-comms, because it has left with comms_leave. comms_join brings it back.",
};
const DEAF =
  "This session is not in agent-comms, because its monitor agent-communication-channel is not running, so it can't receive. That is so with claude -p. comms_join lets it send all the same.";

/** Remembers what the hub says about itself, new with every connection, and what it still has to answer. */
class ToolsClient extends HubClient {
  private abilities: unknown[] = [];
  private open = 0;

  override async request(frame: Frame, ms?: number): Promise<Frame> {
    this.open++;
    try {
      const ok = await super.request(frame, ms);
      if (frame.type === "hello") this.abilities = Array.isArray(ok.can) ? ok.can : [];
      return ok;
    } finally {
      this.open--;
    }
  }

  get busy() {
    return this.open > 0;
  }

  can(what: "message.key") {
    return this.ready && this.abilities.includes(what);
  }
}

const NOT_YET =
  "This session is not in agent-comms yet, because its monitor agent-communication-channel has not started yet. That takes a few seconds after the start of a session; messages for it wait until then. Try again in a moment. (With claude -p it never starts; there, comms_join lets the session send.)";

export class Member {
  hub: ToolsClient;
  /** Tells the hub the new id after `/clear`, and then takes the place of `hub`. */
  private next?: ToolsClient;
  /** Those before, until they have their last answers. */
  private readonly old = new Set<ToolsClient>();
  /** What became of earlier messages. Told with the next answer of a tool, so it wakes nobody. */
  news: string[] = [];
  /** Name and id of the receivers of messages that were not read yet. */
  readonly pending = new Map<string, string>();
  private joined = false;
  private asked = false;
  private wrongVersion = false;
  private lastState = "";
  private readonly told = new Set<string>();
  /** The hub does not know the watcher's role, so this session can't receive. */
  refused = false;
  private readonly began = Date.now();

  constructor(
    readonly log: SessionLog,
    private readonly settings: Settings,
  ) {
    this.hub = this.client();
  }

  private client(): ToolsClient {
    let id = "";
    const client: ToolsClient = new ToolsClient({
      role: "session",
      version: VERSION,
      startHub: true,
      session: () => {
        const info = client === this.next ? this.log.info() : this.log.hello();
        id = info.id;
        // agent-voice connects for the same session, and does nothing with news about messages.
        return { ...info, messages: true };
      },
      onFrame: (f) => this.take(f),
      onReady: () => {
        if (client === this.next) {
          this.old.add(this.hub);
          this.hub = client;
          this.next = undefined;
        }
        if (id !== this.log.known) this.log.write({ ev: "known", session: id });
        this.sendState(true);
      },
      onRefused: () => (this.wrongVersion = true),
    });
    return client;
  }

  /**
   * `/clear` has given the session a new id. The hub knows a process only while something of it is
   * connected, so the new connection comes first and the old one ends after it. Otherwise the hub would
   * make another session of it, and what waits for this one would never arrive.
   */
  private handOver() {
    for (const client of this.old) {
      if (client.busy) continue;
      client.stop();
      this.old.delete(client);
    }
    if (!this.hub.ready) {
      // First the hub has to find the session again, by the id it knows.
      this.next?.stop();
      this.next = undefined;
    } else if (!this.next && this.log.info().id !== this.log.known) {
      this.next = this.client();
      this.next.start();
    }
  }

  private stop() {
    for (const client of [this.hub, this.next, ...this.old]) client?.stop();
    this.next = undefined;
    this.old.clear();
  }

  private take(f: Frame) {
    if (f.type === "session.parted") return this.log.write({ ev: "parted" });
    if (f.type !== "message.state" || typeof f.message !== "string") return;
    // During a change the hub tells both connections.
    const what = `${f.message} ${f.state}`;
    if (this.told.has(what)) return;
    this.told.add(what);
    if (f.state === "handed-over") {
      const to = this.pending.get(f.message) ?? safeId(f.to);
      this.news.push(`${safeId(f.message)} to ${to} has been read since.`);
    }
    if (f.state === "expired") {
      const { message, to, name } = f;
      this.log.write({ ev: "expired", frame: { message, to, name } });
    }
    if (f.state === "refused") {
      const { message, to, text, unsure } = f;
      this.log.write({ ev: "undelivered", frame: { message, to, text, unsure } });
    }
    this.pending.delete(f.message);
  }

  /** Nothing if the session takes part. */
  private whyOut(): Out | undefined {
    const { join, worker } = this.settings;
    const age = Date.now() - this.began;
    if (join === "0") return OFF;
    if (worker && join !== "1") return WORKER;
    // Without the file, only the id from the environment is known, and that can be an earlier session's.
    if (!this.log.readable || (!this.log.started && age < HOOK_MS))
      return { text: "This session is still starting. Try again in a moment.", soon: true };
    if (hasLeft(this.log.info().id)) return LEFT;
    // Once in, it stays in without a watcher: it can still send, and the hub keeps what comes.
    if (this.joined || this.asked || join === "1" || this.receives()) return;
    return this.monitorStarting() ? { text: NOT_YET, soon: true } : { text: DEAF };
  }

  /** No monitor has reported yet, and it is too early to say that there is none. */
  monitorStarting() {
    return this.log.watcher === undefined && Date.now() - this.began < MONITOR_MS;
  }

  receives() {
    return alive(this.log.watcher);
  }

  /** To be called a few times in a second. */
  tick(): Out | undefined {
    for (const e of this.log.update()) {
      if (e.ev === "asked") this.asked = e.yes === true;
      if (e.ev === "refused") this.refused = true;
      if (e.ev === "watching") this.refused = false;
    }
    const out = this.whyOut();
    if (!out !== this.joined) {
      this.joined = !out;
      this.log.write({ ev: out ? "out" : "in" });
      if (out) this.stop();
      else this.hub.start();
    }
    if (!out) this.handOver();
    this.sendState();
    return out;
  }

  private sendState(always = false) {
    if (!this.hub.ready) return;
    const { state, title } = this.log;
    const now = JSON.stringify([state, title]);
    if (now === this.lastState && !always) return;
    if (this.hub.send({ type: "session.state", state, ...(title ? { title } : {}) }))
      this.lastState = now;
  }

  /** Waits a moment for the connection. Throws with the reason if there is none. */
  async enter(ms = CONNECT_MS) {
    const end = Date.now() + ms;
    for (;;) {
      const out = this.tick();
      if (out && !out.soon) throw new Error(out.text);
      if (!out && this.hub.ready) return;
      if (this.wrongVersion)
        throw new Error(
          "The parts of agent-comms have different versions. The user has to update it.",
        );
      if (Date.now() >= end)
        throw new Error(
          out?.text ??
            "The background process of agent-comms can't be reached. It is started again by itself; try again in a moment.",
        );
      await Bun.sleep(25);
    }
  }

  async join(ms: number) {
    const out = this.tick();
    if (out?.fixed) throw new Error(out.text);
    unmarkLeft(this.log.info().id);
    this.asked = true;
    this.log.write({ ev: "asked", yes: true });
    await this.enter(ms);
  }

  leave(): boolean {
    const was = !this.tick();
    markLeft(this.log.info().id);
    this.asked = false;
    this.log.write({ ev: "asked", yes: false });
    this.tick();
    return was;
  }
}
