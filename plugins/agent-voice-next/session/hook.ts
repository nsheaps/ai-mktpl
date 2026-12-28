/**
 * Called by Claude Code's hooks. Writes down what the page shows about the session: what it is doing,
 * its model, its tasks. At the start it also tells the session about an open call. Otherwise it prints
 * nothing, and it never fails, so it can't disturb the session.
 */
import { claudePid } from "./claude-pid.ts";
import { CONTEXT } from "./format.ts";
import {
  append,
  callToResume,
  otherWithCode,
  processFile,
  readAll,
  sessionFile,
  type Ev,
} from "./store.ts";
import { fromTaskTool } from "./tasks.ts";

export function eventOf(input: any): Ev | undefined {
  const about = {
    session: input.session_id,
    title: input.session_title,
    model: typeof input.model === "string" ? input.model : input.model?.id,
    effort: input.effort?.level,
  };
  switch (input.hook_event_name) {
    case "SessionStart":
      return { ev: "start", source: input.source, cwd: input.cwd, ...about };
    case "UserPromptSubmit":
      return { ev: "prompt", ...about };
    case "StopFailure":
      // The turn is over, but nobody knows what of the words was read in it, so this is no "stop".
      return { ev: "idle", ...about };
    case "Stop":
      // `again`: a Stop hook had sent the session back to work, so this is still the same turn.
      return { ev: "stop", ...(input.stop_hook_active ? { again: true } : {}), ...about };
    case "Notification":
      return input.notification_type === "idle_prompt" ? { ev: "idle", ...about } : undefined;
    case "PreCompact":
      return { ev: "compact", ...about };
    case "PostCompact":
      return { ev: "compacted", ...about };
    case "ContextUsed": // from hooks/context-used.ts, not from Claude Code
      return { ev: "context", used: input.used, size: input.size, compactsAt: input.compactsAt };
  }
}

/** Is this session in a call, or about to be? The same rules as in `Call.start`. */
function hasCall(session: string, claude: number): boolean {
  const last = (file: string) => readAll(file).findLast((e) => e.ev === "call");
  // After /clear the conversation has a new id, but the process and its call are the same. If the
  // agent has left the call, the variable doesn't open it again.
  const here = last(processFile(claude));
  // `away`: it waits, because the call belongs to a session that is being restarted.
  if (here) return here.open === true && !here.away;
  if (callToResume(session)) return true;
  return !!process.env.AGENT_VOICE_CODE?.trim() && !otherWithCode(claude, session);
}

if (import.meta.main) {
  try {
    const input = JSON.parse(await Bun.stdin.text());
    if (input.hook_event_name === "PostToolUse") {
      // A helper agent's list is not the session's list.
      const changes = input.agent_id
        ? []
        : fromTaskTool(input.tool_name, input.tool_input, input.tool_response);
      for (const task of changes) append(sessionFile(input.session_id), { ev: "task", task });
    } else {
      const ev = input.agent_id ? undefined : eventOf(input);
      const claude = claudePid();
      if (ev?.ev === "start" && hasCall(input.session_id, claude)) {
        const about = { hookEventName: "SessionStart", additionalContext: CONTEXT };
        console.log(JSON.stringify({ hookSpecificOutput: about }));
      }
      if (ev) append(processFile(claude), ev);
    }
  } catch {
    // The page then shows less. The session goes on.
  }
  process.exit(0);
}
