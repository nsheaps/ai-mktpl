/**
 * The small files through which the processes of one session (tools, watcher, hooks) tell each other
 * what happened. One JSON object per line, only ever added at the end, readable only for the user.
 * They never hold the text of a message.
 *
 * `append`, `Tail`, `parseLines` and `alive` are copies from agent-voice.
 */
import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Ev = { ev: string; at?: number; [key: string]: any };

const DAY = 24 * 3600_000;
export const LEFT_FOR_MS = 30 * DAY;

export const baseDir = () => process.env.AGENT_COMMS_DIR || join(homedir(), ".agent-comms");
export const socketPath = () => join(baseDir(), "run", "hub.sock");
const dir = () => join(baseDir(), "comms");

/** What happened in one running Claude Code process. */
export const processFile = (claudePid: number) => join(dir(), `pid-${claudePid}.jsonl`);
/** Is there while a session stays out after `comms_leave`. Its age counts. */
const leftFile = (sessionId: string) =>
  join(dir(), `left-${sessionId.replace(/[^A-Za-z0-9-]/g, "_")}`);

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

export function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function markLeft(sessionId: string) {
  mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(leftFile(sessionId), "", { mode: 0o600 });
}

export function unmarkLeft(sessionId: string) {
  try {
    unlinkSync(leftFile(sessionId));
  } catch {
    // It had not left.
  }
}

export function hasLeft(sessionId: string, now = Date.now()): boolean {
  return now - leftAt(sessionId) < LEFT_FOR_MS;
}

/** When, or -Infinity. The hub looks too: it may not have run when the session left. */
export function leftAt(sessionId: string): number {
  try {
    return statSync(leftFile(sessionId)).mtimeMs;
  } catch {
    return -Infinity;
  }
}

/** Removes files of processes that ended, and marks of sessions that left more than 30 days ago. */
export function sweep(now = Date.now()) {
  let names: string[] = [];
  try {
    names = readdirSync(dir());
  } catch {
    return;
  }
  for (const name of names) {
    const file = join(dir(), name);
    const pid = /^pid-(\d+)\.jsonl$/.exec(name);
    try {
      const old = now - statSync(file).mtimeMs > LEFT_FOR_MS;
      if (pid ? !alive(Number(pid[1])) : name.startsWith("left-") && old) unlinkSync(file);
    } catch {
      // Another session was faster.
    }
  }
}
