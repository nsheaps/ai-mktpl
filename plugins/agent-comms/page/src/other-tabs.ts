// A link to a task that is opened outside the call: if the call is in another tab of this browser,
// that one opens the task, and this page doesn't push it out. The code isn't exchanged.

import { randomId } from "./frames.ts";
import { KEY } from "./storage.ts";

/** `title` is empty if that call's list doesn't have the task. */
type Heard = (title: string) => void;

/** `open` is for the tab with the call. Without one it returns nothing, and no answer goes out. */
export function otherTabs(open: (task: string) => string | undefined) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(KEY + "task");
  const asked = new Map<string, Heard>();
  channel.onmessage = ({ data }) => {
    const { ask, task, re, title } = (data ?? {}) as Record<string, unknown>;
    if (typeof ask === "string" && typeof task === "string") {
      const found = open(task);
      if (found !== undefined) channel.postMessage({ re: ask, title: found });
    } else if (typeof re === "string" && typeof title === "string") {
      asked.get(re)?.(title);
      asked.delete(re); // The first answer counts.
    }
  };
  return (task: string, heard: Heard) => {
    const ask = randomId("ask");
    asked.set(ask, heard);
    channel.postMessage({ ask, task });
  };
}
