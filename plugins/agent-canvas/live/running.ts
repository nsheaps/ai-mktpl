// The page stays, and a newer version of its program takes the place of the one that runs: so the full
// screen stays, too. What one of them leaves for the next one stands on `window`.
import type { Kept } from "./kept.ts";

type Running = {
  /** Which one runs now, or "" for the one the page came with. */
  version: string;
  /** Ends it, and gives what was on the screen. */
  stop: () => Kept | undefined;
  /** When each version was left. */
  left: Record<string, number>;
};
declare global {
  interface Window {
    agentCanvas?: Running;
  }
}

/** Everything this program keeps going hangs on it: listeners, timers, the connection, the screen. */
export const ending = new AbortController();

/** From here on this program is the one that runs. Gives what the one before it has shown. */
export function takeOver(stop: () => Kept | undefined): Kept | undefined {
  const before = window.agentCanvas;
  const kept = before?.stop();
  window.agentCanvas = {
    version: before?.version ?? "",
    left: before?.left ?? {},
    stop: () => {
      const last = stop();
      ending.abort();
      return last;
    },
  };
  return kept;
}
