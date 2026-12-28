/**
 * The task list for the page. It comes from two sources, and the later change counts: the session's
 * own task tools, seen by a hook, and the tool call_tasks for what those don't have (priority, on
 * hold, what is needed from the user), or for a session without task tools.
 */
import type { Ev } from "./store.ts";

export type Need = { id: string; text: string; kind: string; yes?: string; no?: string };
export type Task = {
  id: string;
  title: string;
  text?: string;
  state: string;
  priority?: number;
  blockedBy?: string[];
  /** "user": it stands still because of the user, not only wants something from them. */
  blockedOn?: string;
  session?: string;
  needs?: Need[];
  /** When it was finished, if that was seen. */
  doneAt?: number;
};

export const STATES = ["done", "doing", "next", "hold", "blocked", "paused"];
const FROM_CLAUDE: Record<string, string> = {
  pending: "next",
  in_progress: "doing",
  completed: "done",
};
const MAX_TASKS = 500;
const MAX_TEXT = 20_000;
const MAX_BYTES = 1_000_000; // a frame has at most 1 MiB, and the rest of the frame needs room too

const record = (x: unknown): Record<string, any> =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, any>) : {};
const strings = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);

/** Checks and trims what somebody wants to change about a task. Unknown fields are left out. */
export function patch(raw: unknown): Record<string, any> | undefined {
  const t = record(raw);
  if (t.id === undefined || String(t.id).trim() === "") return;
  const out: Record<string, any> = { id: String(t.id) };
  if (t.remove === true) return { ...out, remove: true };
  if (typeof t.title === "string") out.title = t.title.slice(0, 500);
  if (typeof t.text === "string") out.text = t.text;
  if (STATES.includes(t.state)) out.state = t.state;
  if (Number.isInteger(t.priority) && t.priority >= 0 && t.priority <= 5) out.priority = t.priority;
  if (Array.isArray(t.blockedBy)) out.blockedBy = strings(t.blockedBy);
  // Anything else, such as null, takes it back.
  if ("blocked_on" in t) out.blockedOn = t.blocked_on === "user" ? "user" : "";
  if (Array.isArray(t.needs)) {
    out.needs = t.needs
      .slice(0, 20)
      .map(record)
      .flatMap((n, i) => {
        if (typeof n.text !== "string") return [];
        const need: Need = {
          // Without one the hub would refuse the whole list.
          id: String(n.id ?? "").trim() || `n${i + 1}`,
          text: n.text.slice(0, 2000),
          kind: n.kind === "yes-no" ? "yes-no" : "text",
        };
        if (typeof n.yes === "string") need.yes = n.yes.slice(0, 500);
        if (typeof n.no === "string") need.no = n.no.slice(0, 500);
        return [need];
      });
  }
  return out;
}

/** What a call of Claude Code's own task tools changed. */
export function fromTaskTool(tool: string, rawInput: unknown, rawResponse: unknown): object[] {
  const input = record(rawInput);
  const response = record(rawResponse);
  if (tool === "TaskList") {
    const tasks = Array.isArray(response.tasks) ? response.tasks.map(record) : [];
    return tasks.flatMap(
      (t) =>
        patch({
          id: t.id,
          title: t.subject,
          state: FROM_CLAUDE[t.status],
          blockedBy: t.blockedBy,
        }) ?? [],
    );
  }
  const id = tool === "TaskCreate" ? record(response.task).id : input.taskId;
  if (id === undefined || response.success === false) return [];
  if (input.status === "deleted") return [{ id: String(id), remove: true }];
  const change = patch({
    ...record(input.metadata),
    id,
    title: input.subject,
    text: input.description,
    state: FROM_CLAUDE[input.status] ?? (tool === "TaskCreate" ? "next" : undefined),
  })!;
  const add = strings(input.addBlockedBy);
  return [add.length ? { ...change, addBlockedBy: add } : change];
}

/** Puts the changes together, in their order. */
export function foldTasks(events: Ev[]): Task[] {
  const tasks = new Map<string, Task>();
  const doneAt = new Map<string, number>(); // outlives `tasks.clear`, which comes before a whole new list
  for (const e of events) {
    if (e.ev === "tasks.clear") tasks.clear();
    if (e.ev !== "task" || !e.task?.id) continue;
    const { remove, addBlockedBy, ...change } = e.task;
    if (remove) {
      tasks.delete(change.id);
      continue;
    }
    const known = tasks.get(change.id);
    const old = known ?? {
      id: change.id,
      title: `Task ${change.id}`,
      state: "next",
    };
    const task: Task = { ...old, ...change };
    if (addBlockedBy) {
      task.blockedBy = [...new Set([...(task.blockedBy ?? []), ...addBlockedBy])];
    }
    if (task.state !== "done") doneAt.delete(task.id);
    else if (known && known.state !== "done" && e.at) doneAt.set(task.id, e.at);
    delete task.doneAt;
    const at = doneAt.get(task.id);
    if (at) task.doneAt = at;
    tasks.set(task.id, task);
  }
  return [...tasks.values()];
}

export type TaskList = {
  tasks: Task[];
  /** How many are not in the list; missing if all are. */
  leftOut?: number;
};

/** The list as it goes to the hub: blocked where another task is open, and within the limits. */
export function tasksForHub(all: Task[], session: string, most = MAX_TASKS): TaskList {
  const open = new Set(all.filter((t) => t.state !== "done").map((t) => t.id));
  const whole = all.map((t) => {
    const blockedBy = (t.blockedBy ?? []).filter((id) => open.has(id));
    const { blockedBy: _, blockedOn, ...rest } = t;
    return {
      ...rest,
      ...(blockedBy.length ? { blockedBy } : {}),
      ...(blockedOn && t.state !== "done" ? { blockedOn } : {}),
      state: t.state === "next" && blockedBy.length ? "blocked" : t.state,
      session,
    };
  });
  const tasks = withinSize(without(whole, whole.length - most));
  const leftOut = all.length - tasks.length;
  return { tasks, ...(leftOut ? { leftOut } : {}) };
}

/** Leaves out so many: first the finished ones, the oldest first, and open ones only after that. */
function without(tasks: Task[], count: number): Task[] {
  if (count <= 0) return tasks;
  const done = tasks.filter((t) => t.state === "done");
  // Without a time it was finished before anybody looked, so it counts as the oldest.
  done.sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
  const open = tasks.filter((t) => t.state !== "done");
  const out = new Set([...done, ...open].slice(0, count));
  return tasks.filter((t) => !out.has(t));
}

function withinSize(tasks: Task[]): Task[] {
  for (const cap of [MAX_TEXT, 10_000, 5000, 2000, 800, 200, 0]) {
    const short = (text: string) => shorten(text, Math.max(100, cap / 5));
    tasks = tasks.map((t) => ({
      ...t,
      ...(t.text ? { text: shorten(t.text, cap) } : {}),
      ...(t.needs
        ? {
            needs: t.needs.map((n) => ({
              ...n,
              text: short(n.text),
              ...(n.yes ? { yes: short(n.yes) } : {}),
              ...(n.no ? { no: short(n.no) } : {}),
            })),
          }
        : {}),
    }));
    if (fits(tasks)) return tasks;
  }
  // Only with hundreds of tasks full of questions.
  while (!fits(tasks)) tasks = without(tasks, Math.ceil(tasks.length / 10));
  return tasks;
}

const fits = (tasks: Task[]) => Buffer.byteLength(JSON.stringify(tasks)) <= MAX_BYTES;

const NOTE = "\n\n… (shortened)";
function shorten(text: string, max: number) {
  if (text.length <= max) return text;
  const kept = text.endsWith(NOTE) ? text.slice(0, -NOTE.length) : text;
  return kept.slice(0, Math.max(0, max - NOTE.length)).toWellFormed() + NOTE;
}
