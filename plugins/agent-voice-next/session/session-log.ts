/** What is known about the running session, put together from its process file. */
import { basename } from "node:path";
import { append, processFile, Tail, type Ev } from "./store.ts";

export type State = "idle" | "working" | "compacting";

/** Claude Code doesn't say whether it reports the end when compacting fails or is broken off. */
const LONGEST_COMPACTING_MS = 10 * 60_000;

export class SessionLog {
  id = process.env.CLAUDE_CODE_SESSION_ID || "";
  title = "";
  cwd = process.cwd();
  model?: string;
  effort?: string;
  /** In tokens. Nothing while it isn't known: before the first answer, and after compacting. */
  context?: { used: number; size: number; compactsAt?: number };
  state: State = "idle";
  /** A SessionStart hook has reported. Until then `id` may be the one of an earlier session. */
  started = false;
  watcher?: number;
  /** The process with the call's tools. */
  tools?: number;
  callOpen = false;
  private before: State = "idle";
  private compactingSince = 0;
  private readonly tail: Tail;

  constructor(readonly claude: number) {
    this.tail = new Tail(processFile(claude));
  }

  write(ev: Ev) {
    append(processFile(this.claude), ev);
  }

  /** Takes in what is new and returns it. */
  update(): Ev[] {
    const events = this.tail.read();
    for (const e of events) this.take(e);
    if (Date.now() - this.compactingSince > LONGEST_COMPACTING_MS) this.compactingEnds();
    return events;
  }

  info() {
    return {
      id: this.id || `pid-${this.claude}`,
      pid: this.claude,
      title: this.name(),
      cwd: this.cwd,
      program: "claude-code",
    };
  }

  name() {
    return this.title || `${basename(this.cwd) || "session"} ${this.id.slice(0, 4)}`.trim();
  }

  /** Only if it is still going on: a report that comes late must not end the turn after it. */
  private compactingEnds() {
    if (this.state === "compacting") this.state = this.before;
  }

  private take(e: Ev) {
    if (e.model) this.model = modelName(e.model);
    if (e.effort) this.effort = e.effort;
    if (e.title) this.title = e.title;
    switch (e.ev) {
      case "start":
        this.started = true;
        if (e.session) this.id = e.session;
        if (e.cwd) this.cwd = e.cwd;
        this.context = undefined;
        if (e.source !== "compact") this.state = "idle";
        else this.compactingEnds();
        break;
      case "prompt":
        this.state = "working";
        break;
      case "stop":
      case "idle":
        this.state = "idle";
        break;
      case "compact":
        if (this.state !== "compacting") this.before = this.state;
        this.state = "compacting";
        this.compactingSince = Number(e.at) || Date.now();
        break;
      case "context":
        this.context = contextOf(e);
        break;
      case "compacted":
        this.context = undefined;
        this.compactingEnds();
        break;
      // It can use its tools again, so the end was missed.
      case "read":
      case "whole":
        this.compactingEnds();
        break;
      case "watch":
        this.watcher = e.pid;
        break;
      case "tools":
        this.tools = e.pid;
        break;
      case "call":
        this.callOpen = !!e.open;
        break;
    }
  }
}

function contextOf({ used, size, compactsAt }: Ev): SessionLog["context"] {
  const isCount = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
  if (!isCount(used) || !isCount(size) || !size) return;
  return { used, size, ...(isCount(compactsAt) ? { compactsAt } : {}) };
}

/** `claude-opus-5-6` becomes `Opus 5.6`. A name of another form stays as it is. */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(id);
  if (!m) return id;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}`;
}
