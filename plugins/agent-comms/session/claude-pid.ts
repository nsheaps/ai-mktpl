/** Finds the Claude Code process that this program belongs to, by going up through its parents. */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

/** A background session calls itself `claude bg-spare`, so a name with a space isn't a path to be cut. */
const nameOf = (program: string) => (/^claude\b/.test(program) ? program : basename(program));

/** The native installer names the program after its version: …/claude/versions/2.1.358 */
const isClaude = (program: string) =>
  /^claude( bg-|$)/.test(nameOf(program)) ||
  /\/claude\/versions\/\d+\.\d+\.\d+[^/]*$/.test(program);

/** What background sessions run under. All of them have the same daemon, so it is never one of them. */
const isHost = (program: string, args: string) =>
  /^claude (bg-pty-host|daemon)\b/.test(nameOf(program)) ||
  /^ daemon run( -|$)/.test(
    args.startsWith(program) ? args.slice(program.length) : args.replace(/^\S+/, ""),
  );

/** `argsOf`: the daemon has the same name as a session, only its arguments tell. */
export function findClaude(
  table: string,
  from: number,
  argsOf: (pid: number) => string = () => "",
): number | undefined {
  const rows = new Map<number, { parent: number; program: string }>();
  for (const line of table.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) rows.set(Number(m[1]), { parent: Number(m[2]), program: m[3]! });
  }
  let pid = from;
  let below: number | undefined;
  for (let i = 0; i < 12; i++) {
    const row = rows.get(pid);
    if (!row) return;
    const { program } = row;
    // Whatever its name, what a host has started is the session.
    if (isHost(program, isClaude(program) ? argsOf(pid) : "")) return below;
    if (isClaude(program)) return pid;
    below = pid;
    pid = row.parent;
  }
}

const ps = (...args: string[]) =>
  spawnSync("/bin/ps", args, { encoding: "utf8", maxBuffer: 1 << 24 }).stdout ?? "";

export function claudePid(): number {
  const given = Number(process.env.AGENT_VOICE_CLAUDE_PID); // for tests
  if (given) return given;
  const argsOf = (pid: number) => ps("-o", "args=", "-p", String(pid)).trim();
  return findClaude(ps("-axo", "pid=,ppid=,comm="), process.pid, argsOf) ?? process.ppid;
}
