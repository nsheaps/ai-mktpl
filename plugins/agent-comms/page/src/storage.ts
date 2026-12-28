// What the page keeps, and nothing else. The code is never stored: it is in the address.

import { isSpeed, type Speed } from "./glide.ts";
import type { Chosen } from "./devices.ts";
import { ON_AT_FIRST } from "./keep-awake.ts";
import { RELEASE_AT_FIRST } from "./release.ts";
import { PREVIEW } from "./version.ts";

/** The preview shares its origin with the page in use, so it has names of its own. */
export const KEY = PREVIEW ? "agent-comms-preview/1/" : "agent-comms/1/";
/** Other tabs are told of a change in localStorage; the preview keeps to its own tab. */
const settings = () => (PREVIEW ? sessionStorage : localStorage);
const tab = () => sessionStorage;
export const MOST_TRANSCRIPT = 2_000_000;
export const RESUME_MS = 60_000;

export type Settings = {
  name: string;
  push: boolean;
  /** In the call without its sound. */
  chat: boolean;
  update: boolean;
  sounds: boolean;
  unheard: boolean;
  /** The words said stand below each reply that has its own. Else a press shows them. */
  words: boolean;
  motion: Speed;
  background: boolean;
  /** On a phone the microphone is only open while the user talks. */
  release: boolean;
};
/** `quiet`: nothing may be heard, because the user may be asleep. */
/** `first`: the page had not been in the call yet, so it isn't one that comes back. Its value is when
    the user pressed for joining, and `asks`: the hub has not answered that press. */
export type Resume = {
  at: number;
  muted: boolean;
  name: string;
  quiet?: boolean;
  first?: number;
  asks?: boolean;
};

// The browser may block storage; even naming it throws then. The call works all the same.
type Where = () => Storage;

function read(where: Where, key: string): unknown {
  try {
    return JSON.parse(where().getItem(KEY + key) ?? "null");
  } catch {
    return null;
  }
}

function write(where: Where, key: string, text: string): void {
  try {
    where().setItem(KEY + key, text);
  } catch {
    // Full or switched off: the Mac has the history anyway.
  }
}

function drop(where: Where, key: string): void {
  try {
    where().removeItem(KEY + key);
  } catch {
    // Then nothing was stored either.
  }
}

/** `before` counts only as long as this page has saved no settings of its own. */
export function loadSettings(before: Partial<Settings> = {}): Settings {
  const saved = (read(settings, "settings") ?? before) as Partial<Settings>;
  return {
    name: typeof saved.name === "string" ? saved.name : "",
    push: saved.push === true,
    chat: saved.chat === true,
    update: saved.update !== false,
    sounds: saved.sounds !== false,
    unheard: saved.unheard === true,
    words: saved.words === true,
    motion: isSpeed(saved.motion) ? saved.motion : "normal",
    release: typeof saved.release === "boolean" ? saved.release : RELEASE_AT_FIRST,
    background: typeof saved.background === "boolean" ? saved.background : ON_AT_FIRST,
  };
}

export const saveSettings = (values: Settings) =>
  write(settings, "settings", JSON.stringify(values));

/** Microphone and loudspeaker, by the browser's ids. They only mean something in this browser. */
export const saveDevices = (chosen: Chosen) => write(settings, "devices", JSON.stringify(chosen));
export function loadDevices(): Chosen {
  const saved = read(settings, "devices") as Chosen | null;
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  return { microphone: text(saved?.microphone), speaker: text(saved?.speaker) };
}

/** Failed joins, see failed-joins.ts. Fixed words only. */
export const saveTries = (tries: object[]) =>
  tries.length > 0 ? write(settings, "tries", JSON.stringify(tries)) : drop(settings, "tries");
export const loadTries = () => read(settings, "tries");

/** The user has closed the line about the browser's desktop mode. */
export const saveDesktopHint = () => write(settings, "desktop-hint", "false");
export const wantsDesktopHint = () => read(settings, "desktop-hint") !== false;

export const saveResume = (resume: Resume) => write(tab, "resume", JSON.stringify(resume));

/** Gives the values once and removes them, so that a page that fails doesn't start again forever. */
export function takeResume(now: number): Resume | undefined {
  const saved = read(tab, "resume") as Resume | null;
  drop(tab, "resume");
  if (typeof saved?.at !== "number" || now - saved.at >= RESUME_MS) return undefined;
  const { at, muted, name, quiet, first, asks } = saved;
  return {
    at,
    muted: muted === true,
    name: String(name ?? ""),
    quiet: quiet === true,
    first: typeof first === "number" ? first : undefined,
    asks: asks === true,
  };
}

/** What the page takes along to its new address: whether the user was muted in the call, and that the
 *  code in the address is one of their own. */
export type Arrival = { muted: boolean; own: boolean };
export const saveArrival = (arrival: Arrival) => write(tab, "arrival", JSON.stringify(arrival));
export const dropArrival = () => drop(tab, "arrival");
export function loadArrival(): Arrival {
  const saved = read(tab, "arrival") as Partial<Arrival> | null;
  return { muted: saved?.muted === true, own: saved?.own === true };
}

export const saveTranscript = (packed: string) => write(tab, "transcript", packed);
export const dropTranscript = () => drop(tab, "transcript");
export function loadTranscript(): { call: string; entries: unknown } | undefined {
  const saved = read(tab, "transcript") as { call?: unknown; entries?: unknown } | null;
  return typeof saved?.call === "string" ? { call: saved.call, entries: saved.entries } : undefined;
}

/** Which replies of this call the user never heard. Longer than the tab, because somebody who hangs up
 *  and joins again shouldn't find them all in the chat. Only the ids, and only of the last call. */
const MOST_UNHEARD = 1_000;
export const saveUnheard = (call: string, ids: Iterable<string>) =>
  write(settings, "not-heard", JSON.stringify({ call, ids: [...ids].slice(-MOST_UNHEARD) }));
export function loadUnheard(call: string): string[] {
  const saved = read(settings, "not-heard") as { call?: unknown; ids?: unknown } | null;
  if (saved?.call !== call || !Array.isArray(saved.ids)) return [];
  return saved.ids.filter((id) => typeof id === "string");
}

/** What the sound was like while the page was out of sight. Known words and numbers only. */
export type Seen = { at: number; text: string };
export const MOST_SEEN = 20;
export const saveSeen = (lines: Seen[]) => write(settings, "seen", JSON.stringify(lines));
export function loadSeen(): Seen[] {
  const saved = read(settings, "seen");
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((one) => typeof one?.at === "number" && typeof one.text === "string")
    .slice(-MOST_SEEN);
}

/** What is written in the text field and not sent. */
export const saveDraft = (text: string) =>
  text ? write(tab, "draft", JSON.stringify(text)) : drop(tab, "draft");
export const loadDraft = () => String(read(tab, "draft") ?? "");

/** Messages and answers the hub has not confirmed. They are sent again after a reload. */
export type Unsent = { type: string; id: string; [field: string]: unknown };
export const saveUnsent = (frames: Unsent[]) =>
  frames.length ? write(tab, "unsent", JSON.stringify(frames)) : drop(tab, "unsent");
export function loadUnsent(): Unsent[] {
  const saved = read(tab, "unsent");
  return Array.isArray(saved) ? saved.filter((one) => typeof one?.id === "string") : [];
}

/** The version this tab has already reloaded for, so that it happens once. */
export const triedVersion = () => read(tab, "tried");
export const saveTried = (version: string) => write(tab, "tried", JSON.stringify(version));

/** What is written about tasks and not sent, or was not taken. */
export function loadTaskTexts<T>(): [string, T][] {
  const saved = read(tab, "task-texts");
  return Array.isArray(saved) ? saved.filter((one) => typeof one?.[1]?.text === "string") : [];
}
export const saveTaskTexts = (texts: [string, unknown][]) =>
  texts.length ? write(tab, "task-texts", JSON.stringify(texts)) : drop(tab, "task-texts");

/** Points of tasks that were answered, until the session takes them off the list. */
export function loadAnswered(): Map<string, string> {
  const saved = read(tab, "answered");
  return new Map(Array.isArray(saved) ? saved : []);
}
export const saveAnswered = (answered: Map<string, string>) =>
  write(tab, "answered", JSON.stringify([...answered]));

/** Which lists of tasks the user has folded or unfolded. */
export function loadFolds(): Map<string, boolean> {
  const saved = read(tab, "folds");
  return new Map(Array.isArray(saved) ? saved : []);
}
export const saveFolds = (folds: Map<string, boolean>) =>
  write(tab, "folds", JSON.stringify([...folds]));

/** The note of the old page that was used, by its time. The note itself is not touched. */
export const usedOldNote = () => read(tab, "old-note");
export const saveOldNote = (at: number) => write(tab, "old-note", String(at));

/** The colours of the people in this call. */
export function loadColors(): [string, number][] {
  const saved = read(tab, "colors");
  if (!Array.isArray(saved)) return [];
  return saved.filter((one) => typeof one?.[0] === "string" && typeof one[1] === "number");
}
export const saveColors = (colors: [string, number][]) =>
  write(tab, "colors", JSON.stringify(colors));
