// Keeps the screen on while the page can be seen. A browser may refuse, for example to save power,
// and it takes the permission back whenever the page is hidden.

import { ending } from "./running.ts";

type Sentinel = Pick<WakeLockSentinel, "addEventListener"> &
  Partial<Pick<WakeLockSentinel, "release">>;
type Screen = { request(type: "screen"): Promise<Sentinel> };

/** `failed` is called when the screen may turn off, once until it has worked again. */
export function keepAwake(
  failed: () => void,
  page: Pick<Document, "visibilityState" | "addEventListener"> = document,
  screen: Screen | undefined = navigator.wakeLock, // Older browsers don't have it.
  againAfterMs = 1000,
  signal: AbortSignal = ending.signal,
): void {
  let held = false;
  let asking = false;
  let said = false;
  const ask = async () => {
    if (held || asking || signal.aborted || page.visibilityState !== "visible") return;
    asking = true;
    try {
      if (!screen) throw new Error("not in this browser");
      const sentinel = await screen.request("screen");
      const release = () => void sentinel.release?.();
      if (signal.aborted) return release();
      signal.addEventListener("abort", release, { once: true });
      held = true;
      said = false;
      sentinel.addEventListener("release", () => {
        held = false;
        signal.removeEventListener("abort", release);
        setTimeout(() => void ask(), againAfterMs); // Does nothing if the page is hidden.
      });
    } catch {
      // Hidden in the meantime is no failure.
      if (!said && page.visibilityState === "visible") {
        said = true;
        failed();
      }
    } finally {
      asking = false;
    }
  };
  page.addEventListener("visibilitychange", () => void ask(), { signal });
  // Some browsers only allow it right after a tap or a key.
  for (const what of ["pointerup", "keyup"])
    page.addEventListener(what, () => void ask(), { signal });
  void ask();
}
