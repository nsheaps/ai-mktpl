/**
 * Called by Claude Code's hooks. Writes down when the session starts, begins a turn and ends one: from
 * that the watcher knows what has been read, and the hub the session's name and state. Never prints
 * anything and never fails, so it can't disturb the session.
 */
import { claudePid } from "./claude-pid.ts";
import { append, hasLeft, markLeft, processFile, Tail, type Ev } from "./store.ts";

export function eventOf(input: any): Ev | undefined {
  const about = { session: input.session_id, title: input.session_title };
  switch (input.hook_event_name) {
    case "SessionStart":
      return { ev: "start", source: input.source, cwd: input.cwd, ...about };
    case "UserPromptSubmit":
      return { ev: "prompt", ...about };
    case "Stop":
    case "StopFailure":
      // `again`: a Stop hook had sent the session back to work, so this is still the same turn.
      return { ev: "stop", ...(input.stop_hook_active ? { again: true } : {}), ...about };
  }
}

/** `/clear` gives the session a new id. If it had left, it stays out under the new one too. */
function carryOver(file: string, ev: Ev) {
  if (ev.source !== "clear" || !ev.session) return;
  const before = new Tail(file).read().findLast((e) => e.ev === "start" && e.session);
  if (before && hasLeft(before.session)) markLeft(ev.session);
}

if (import.meta.main) {
  try {
    const input = JSON.parse(await Bun.stdin.text());
    const ev = input.agent_id ? undefined : eventOf(input);
    if (ev) {
      const file = processFile(claudePid());
      carryOver(file, ev);
      append(file, ev);
    }
  } catch {
    // The others then know less. The session goes on.
  }
  process.exit(0);
}
