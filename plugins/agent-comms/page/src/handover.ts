// The one place that decides whether the page begins a call by itself.
// Another source of a code, a name and the mute setting is added here and nowhere else.

import { fromOldPage, oldSettings } from "./old-page.ts";
import { loadSettings, saveResume, takeResume } from "./storage.ts";

export type StartValues = {
  code: string;
  name: string;
  muted: boolean;
  quiet?: boolean;
  /** Before the reload the page had not been in the call yet. When the user pressed for joining. */
  first?: number;
  /** The hub has not answered that press yet. */
  asks?: boolean;
};

/** Older links have the code behind the "#", alone or by name. */
function fromAddress(what: "code" | "name"): string {
  const { searchParams, hash } = new URL(location.href);
  const behind = hash.slice(1);
  // A task may stand beside it: `#one-two-three&task=5`.
  const alone = behind.includes("=") ? behind.split("&")[0]! : behind;
  const plain = what === "code" && !alone.includes("=") ? alone : "";
  const found = searchParams.get(what) ?? new URLSearchParams(behind).get(what);
  if (found || !plain) return found ?? "";
  try {
    return decodeURIComponent(plain.replaceAll("+", " "));
  } catch {
    return plain;
  }
}

export const codeFromAddress = () => fromAddress("code");
/** Set by the page's server on the user's own computer, once their hub has said that this code belongs to one
 *  of its open calls. That the page came from there is not enough: anybody can send a link to it. */
export const isOwnCode = () => document.querySelector('meta[name="own-code"]') !== null;
export const nameFromAddress = () => fromAddress("name");

function reloaded(): boolean {
  const [navigation] = performance.getEntriesByType("navigation");
  return (navigation as PerformanceNavigationTiming | undefined)?.type === "reload";
}

let putBack: (() => void) | undefined;

/** Values for joining at once without a press, or nothing. Until `began`, a further reload gives
 *  them once more: the page still waits for its id then, and can't make a note of its own. */
export function startValues(): StartValues | undefined {
  const values = noted(Date.now());
  if (values) {
    const { muted, name, quiet, first, asks } = values; // Not the code: it is only in the address.
    putBack = () => saveResume({ at: Date.now(), muted, name, quiet, first, asks });
    addEventListener("pagehide", putBack);
  }
  return values;
}

/** The page has begun and makes its own notes, or has failed and must not start again forever. */
export function began(): void {
  if (putBack) removeEventListener("pagehide", putBack);
}

function noted(now: number): StartValues | undefined {
  const old = fromOldPage(now);
  const resume = takeResume(now);
  const code = codeFromAddress();
  // Both notes are gone now. They count only for a reload, not for coming back from elsewhere.
  if (!code || !reloaded()) return undefined;
  if (resume) {
    const { name, muted, quiet, first, asks } = resume;
    return { code, name, muted, quiet, first, asks };
  }
  if (old) return { code, name: loadSettings(oldSettings()).name, muted: old.muted };
  return undefined;
}
