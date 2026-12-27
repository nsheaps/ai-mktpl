// The change from the page that was at this address before. Can be deleted once nobody has that
// page open any more, together with its uses in handover.ts and begin.ts.
//
// What that page has stored is only read, never written or deleted, so the way back stays open.
// The preview doesn't even read it.

import { saveOldNote, usedOldNote, type Settings } from "./storage.ts";
import { PREVIEW } from "./version.ts";

const OLDEST_MS = 60_000;

/** The old page's note about its call, once. */
export function fromOldPage(now: number): { muted: boolean } | undefined {
  if (PREVIEW) return undefined;
  try {
    const note = JSON.parse(sessionStorage.getItem("voice-call-return") ?? "null");
    if (typeof note?.at !== "number" || note.at === usedOldNote()) return undefined;
    saveOldNote(note.at);
    const age = now - note.at;
    if (age < 0 || age >= OLDEST_MS) return undefined;
    return { muted: note.muted !== false }; // Unclear means muted.
  } catch {
    return undefined;
  }
}

export function oldSettings(): Partial<Settings> {
  if (PREVIEW) return {};
  try {
    return {
      name: localStorage.getItem("voice-call-name") ?? "",
      push: localStorage.getItem("voice-call-push-to-talk") === "on",
      update: localStorage.getItem("voice-call-update") !== "off",
    };
  } catch {
    return {}; // Storage is blocked.
  }
}
