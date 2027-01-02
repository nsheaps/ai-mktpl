// What was on the screen goes through a reload, so that the screen isn't empty until the program has
// answered. It lies only in this tab, is taken out at once, and counts for a minute.
import type { Names } from "./canvases.ts";
import type { Other } from "./pages.ts";
import type { Review } from "./review.ts";

const NAME = "agent-canvas/kept";
const COUNTS_MS = 60_000;

/** `number`: the one that was open. `page`: the one that was chosen, out of `others`. */
export type Kept = {
  review: Review;
  pictures: [string, string][];
  number?: string;
  page?: string;
  others?: Other[];
  /** The last call that it has followed. */
  called?: number;
  /** The list of canvases, and the older one that was open. */
  names?: Names;
  older?: { id: string; review: Review };
};
/** `of`: the program's public key, which isn't a secret. */
type Stored = Kept & { at: number; of: string };

export function keepForReload(of: string, kept: Kept): void {
  const stored: Stored = { ...kept, at: Date.now(), of };
  try {
    sessionStorage.setItem(NAME, JSON.stringify(stored));
  } catch {
    // Too large, or the browser keeps nothing. Then it's as it was without this.
  }
}

export function takeKept(of: string): Kept | undefined {
  try {
    const text = sessionStorage.getItem(NAME);
    sessionStorage.removeItem(NAME);
    const kept = JSON.parse(text ?? "null") as Stored | null;
    const age = Date.now() - (kept?.at ?? 0);
    const right = kept?.of === of && age >= 0 && age < COUNTS_MS && Array.isArray(kept.pictures);
    return right ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** What becomes of a view for which nothing new has come in all that time. `own`: this page got it from
 *  the program itself, not through a reload. `goodbye`: the program has ended, or shows nothing. */
export function afterWaiting(now: {
  connected: boolean;
  own: boolean;
  goodbye: boolean;
}): "connected" | "nobody" | "last state" {
  if (now.connected) return "connected";
  return now.own && !now.goodbye ? "last state" : "nobody";
}
