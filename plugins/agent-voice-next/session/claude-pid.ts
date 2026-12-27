/** Finds the Claude Code process that this program belongs to, by going up through its parents. */
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

/** The native installer names the program after its version: …/claude/versions/2.1.358 */
const isClaude = (program: string) =>
  basename(program) === "claude" || /\/claude\/versions\/\d+\.\d+\.\d+[^/]*$/.test(program);

export function findClaude(table: string, from: number): number | undefined {
  const rows = new Map<number, { parent: number; program: string }>();
  for (const line of table.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) rows.set(Number(m[1]), { parent: Number(m[2]), program: m[3]! });
  }
  let pid = from;
  for (let i = 0; i < 12; i++) {
    const row = rows.get(pid);
    if (!row) return;
    if (isClaude(row.program)) return pid;
    pid = row.parent;
  }
}

export function claudePid(): number {
  const given = Number(process.env.AGENT_VOICE_CLAUDE_PID); // for tests
  if (given) return given;
  const ps = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], {
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
  return findClaude(ps.stdout ?? "", process.ppid) ?? process.ppid;
}
