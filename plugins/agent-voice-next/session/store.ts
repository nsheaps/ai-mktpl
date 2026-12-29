/**
 * The small files through which the three processes of one session (tools, watcher, hooks) tell each
 * other what happened. One JSON object per line, only ever added at the end, readable only for the
 * user. They never hold the code of the call or anything that was said.
 */
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Ev = { ev: string; at?: number; [key: string]: any };

export const baseDir = () => process.env.AGENT_COMMS_DIR || join(homedir(), ".agent-comms");
export const socketPath = () => join(baseDir(), "run", "hub.sock");
const dir = () => join(baseDir(), "voice");

/** What happened in one running Claude Code process. */
export const processFile = (claudePid: number) => join(dir(), `pid-${claudePid}.jsonl`);
/** What must outlive a restart of the session: its tasks, and whether it had a call open. */
export const sessionFile = (sessionId: string) =>
  join(dir(), `session-${sessionId.replace(/[^A-Za-z0-9-]/g, "_")}.jsonl`);

export function append(file: string, ev: Ev) {
  mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  appendFileSync(file, JSON.stringify({ at: Date.now(), ...ev }) + "\n", { mode: 0o600 });
}

/** Reads what was added since the last call. A line that is still being written waits. */
export class Tail {
  private offset = 0;
  constructor(readonly file: string) {}

  read(): Ev[] {
    let fd: number;
    try {
      fd = openSync(this.file, "r");
    } catch {
      return [];
    }
    try {
      const size = fstatSync(fd).size;
      if (size <= this.offset) return [];
      const buf = Buffer.alloc(size - this.offset);
      const got = readSync(fd, buf, 0, buf.length, this.offset);
      const end = buf.subarray(0, got).lastIndexOf(10);
      if (end < 0) return [];
      this.offset += end + 1;
      return parseLines(buf.subarray(0, end).toString("utf8"));
    } finally {
      closeSync(fd);
    }
  }
}

function parseLines(text: string): Ev[] {
  const out: Ev[] = [];
  for (const line of text.split("\n")) {
    try {
      const ev = JSON.parse(line);
      if (ev && typeof ev.ev === "string") out.push(ev);
    } catch {
      // A damaged line costs only itself.
    }
  }
  return out;
}

export const readAll = (file: string) => new Tail(file).read();

/** False if there is a file that can't be read. Then `readAll` returns nothing, as if there were none. */
export function canRead(file: string): boolean {
  try {
    accessSync(file, constants.R_OK);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const DAY_MS = 24 * 3600_000;
/** So long a session that is resumed goes back into its call by itself. */
const CALL_MS = 7 * DAY_MS;

/** The call that this session had open when it ended, unless that was too long ago. */
export function callToResume(sessionId: string, now = Date.now()): Ev | undefined {
  const last = readAll(sessionFile(sessionId)).findLast((e) => e.ev === "call");
  // By the time of the note itself: tasks are written to the same file.
  return last?.open && now - (last.at ?? 0) <= CALL_MS ? last : undefined;
}

/** Removes files of processes that ended. Those of sessions stay, however old, since they hold the tasks. */
export function sweep() {
  let names: string[] = [];
  try {
    names = readdirSync(dir());
  } catch {
    return;
  }
  for (const name of names) {
    const pid = /^pid-(\d+)\.jsonl$/.exec(name);
    try {
      if (pid && !alive(Number(pid[1]))) unlinkSync(join(dir(), name));
    } catch {
      // Another session was faster.
    }
  }
}

/**
 * The other running session that has `AGENT_VOICE_CODE` and is in a call, if there is one. A program that it
 * starts inherits the variable, but not its call. However that one was opened: after a restart it comes from
 * the session's file. The same session doesn't count, since its old process may still be ending.
 */
export function otherWithCode(ownPid: number, session: string): number | undefined {
  let names: string[] = [];
  try {
    names = readdirSync(dir());
  } catch {
    return;
  }
  for (const name of names) {
    const pid = Number(/^pid-(\d+)\.jsonl$/.exec(name)?.[1]);
    if (!pid || pid === ownPid || !alive(pid)) continue;
    const events = readAll(join(dir(), name));
    const last = events.findLast((e) => e.ev === "call");
    if (
      last?.open &&
      last.auto &&
      !last.pending &&
      events.findLast((e) => e.session)?.session !== session
    )
      return pid;
  }
}

/**
 * The calls that this conversation is in now, by what its running processes have written down. Normally one or
 * none. The session's own file won't do: older versions don't name the call there.
 */
export function callsOf(session: string): string[] {
  const calls = new Set<string>();
  for (const name of readdirSync(dir())) {
    const pid = Number(/^pid-(\d+)\.jsonl$/.exec(name)?.[1]);
    if (!pid || !alive(pid)) continue;
    const events = readAll(join(dir(), name));
    if (events.findLast((e) => e.session)?.session !== session) continue;
    const last = events.findLast((e) => e.ev === "call");
    if (last?.open && last.call) calls.add(String(last.call));
  }
  return [...calls];
}
