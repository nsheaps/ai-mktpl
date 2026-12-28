// What the hub sends, read so that something odd in it takes nothing else with it.

import type { CallState, Frame, Task } from "./frames.ts";

/** The rows of a list that can be shown. A broken one must not take the others with it. */
export function named<T>(list: unknown, name: string): T[] {
  if (!Array.isArray(list)) return [];
  return list.filter((row) => typeof row?.id === "string" && typeof row[name] === "string");
}

/** A task whose lists are odd is still shown, without them. */
export function wholeTask(task: Task): Task {
  const blockedBy = Array.isArray(task.blockedBy)
    ? task.blockedBy.filter((id) => ["string", "number"].includes(typeof id)).map(String)
    : undefined;
  return { ...task, blockedBy, needs: named(task.needs, "text") };
}

export function callState(frame: Frame): CallState {
  return {
    call: String(frame.call),
    people: named(frame.people, "name"),
    session: frame.session as CallState["session"],
    cannotAnswer: frame.cannotAnswer === true,
    speech: frame.speech as CallState["speech"],
    speechText: typeof frame.speechText === "string" ? frame.speechText : undefined,
    engine: typeof frame.engine === "string" ? frame.engine : undefined,
    voice: typeof frame.voice === "string" ? frame.voice : undefined,
  };
}
