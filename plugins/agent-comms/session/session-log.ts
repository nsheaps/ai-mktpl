/** What is known about the running session, put together from its process file. */
import { spawnSync } from "node:child_process";
import { append, processFile, Tail, type Ev } from "./store.ts";

/** So long between two tries to find out when the process started. */
const AGAIN_MS = 2000;

/** When the process started, in whole seconds rounded down. Nothing if that can't be found out now. */
export function startOf(pid: number, program = "/bin/ps"): number | undefined {
  const ps = spawnSync(program, ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    timeout: 1000,
    killSignal: "SIGKILL",
  });
  return Date.parse(`${(ps.stdout ?? "").trim()} UTC`) || undefined;
}

export class SessionLog {
  id = process.env.CLAUDE_CODE_SESSION_ID || "";
  title = "";
  cwd = process.cwd();
  /** The variable is set for the watcher of another program, see mail.ts. */
  program = process.env.AGENT_COMMS_PROGRAM || "claude-code";
  state: "idle" | "working" = "idle";
  /** The SessionStart hook has reported. Until then `id` may be the one of an earlier session. */
  started = false;
  /** The id under which the hub knows the session. After `/clear` it is the one before, for a moment. */
  known = "";
  watcher?: number;
  tools?: number;
  /** The tools have decided that the session takes part. */
  in = false;
  private readonly tail: Tail;
  private since?: number;
  private triedAt = 0;

  constructor(
    readonly claude: number,
    private readonly start = startOf,
  ) {
    this.tail = new Tail(processFile(claude));
  }

  write(ev: Ev) {
    append(processFile(this.claude), ev);
  }

  /**
   * Takes in what is new and returns it. The system uses process ids again, so the file can begin with
   * what another session has left. With its id this one would get the other's messages.
   */
  update(): Ev[] {
    const since = this.began();
    if (since === undefined) return []; // nothing is lost: it is read as soon as the start is known
    const events = this.tail.read().filter((e) => Number(e.at) >= since);
    for (const e of events) this.take(e);
    return events;
  }

  /** The start of the process is known, so the file can be read. */
  get readable() {
    return this.since !== undefined;
  }

  private began(): number | undefined {
    if (this.since === undefined && Date.now() - this.triedAt >= AGAIN_MS) {
      this.since = this.start(this.claude);
      this.triedAt = Date.now();
    }
    return this.since;
  }

  /** For `hello`: a hub that was started again finds the session only by an id it has heard of. */
  hello() {
    const info = this.info();
    return { ...info, id: this.known || info.id };
  }

  /** The hub makes up a name itself while no title is known. */
  info() {
    return {
      id: this.id || `pid-${this.claude}`,
      pid: this.claude,
      ...(this.title ? { title: this.title } : {}),
      cwd: this.cwd,
      program: this.program,
    };
  }

  private take(e: Ev) {
    if (e.title) this.title = e.title;
    switch (e.ev) {
      case "start":
        this.started = true;
        if (e.session) this.id = e.session;
        if (e.cwd) this.cwd = e.cwd;
        if (e.source !== "compact") this.state = "idle";
        break;
      case "prompt":
        this.state = "working";
        break;
      case "stop":
        this.state = "idle";
        break;
      case "watch":
        this.watcher = e.pid;
        break;
      case "known":
        this.known = e.session;
        break;
      case "tools":
        this.tools = e.pid;
        break;
      case "in":
        this.in = true;
        break;
      case "out":
        this.in = false;
        break;
    }
  }
}
