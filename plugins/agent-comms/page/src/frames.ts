// Frames the page sends and gets, format 1.

import type { Joining, Happening, Try } from "../../link/browser/index.ts";
import type { LinkNumbers } from "../../link/browser/numbers.ts";

export type Frame = { v: 1; type: string; id?: string; re?: string; [field: string]: unknown };

/** Tokens: how many are used, how many fit into the model, and where the session compacts them. */
export type Context = { used: number; size: number; compactsAt?: number };

export type Person = {
  id: string;
  name: string;
  kind: "person" | "agent";
  state?: "idle" | "working" | "compacting" | "needs-user";
  model?: string;
  effort?: string;
  context?: Context;
  mic?: "open" | "muted" | "push";
};

export type CallState = {
  call: string;
  people: Person[];
  session: "here" | "restarting" | "nobody";
  /** The session is alive, but its tools for the call have ended. */
  cannotAnswer?: boolean;
  speech: "ready" | "starting" | "down";
  /** Something to know about speech, not an error. */
  speechText?: string;
  /** Which recognition and which voice are running. */
  engine?: string;
  voice?: string;
};

export type ReplyState = "waiting" | "playing" | "heard" | "cut" | "withdrawn" | "failed" | "shown";

export type Entry = {
  id: string;
  seq?: number;
  at: number;
  end?: number;
  who: { id: string; name: string; kind: "person" | "agent" };
  kind: "words" | "reply";
  text: string;
  state?: ReplyState;
  heard?: number;
  /** What was said instead of the text. Empty: nothing was. `heard` counts in it. */
  spoken?: string;
  /** Why it perhaps wasn't heard although it was played to its end. */
  doubt?: string[];
  /** Something was said and not understood. The text is empty. */
  unclear?: boolean;
  /** The user has typed it. */
  typed?: boolean;
  /** Only in the page: it stood in the chat once, so it stays. */
  seen?: boolean;
};

export type Need = {
  id: string;
  text: string;
  kind: "yes-no" | "text";
  yes?: string;
  no?: string;
};

export type Task = {
  id: string;
  title: string;
  text?: string;
  state: "done" | "doing" | "next" | "hold" | "blocked" | "paused";
  priority?: number;
  blockedBy?: string[];
  /** The task stands still because of the user. `needs` alone doesn't mean that. */
  blockedOn?: string;
  session?: string;
  needs?: Need[];
  /** When it was finished. Without it the order of the list counts. */
  doneAt?: number;
};

export type LinkState =
  | "searching"
  | "connecting"
  | "connected"
  /** Nothing has come for 3 seconds. `connected` follows if it goes on. */
  | "quiet"
  | "lost"
  | "failed"
  | "refused";

/** What the browser half of the link gives the page. A stand-in for tests has the same four. */
export type Link = {
  /** Fails only for a code that is too short. */
  connect(code: string): Promise<void>;
  send(frame: Frame): unknown;
  /** For the debug window. The stand-in may leave it out. */
  numbers?(): Promise<LinkNumbers | undefined>;
  on(
    event: "state",
    handler: (state: LinkState, info?: { code?: string; text?: string }) => void,
  ): void;
  on(event: "frame", handler: (frame: Record<string, unknown>) => void): void;
  /** Sends what is queued first. `connect` may follow. */
  close(): Promise<void>;
  /** How far it has come, more exactly than the state. The stand-in may leave it out. */
  joining?(): Pick<Joining, "stage" | "localNetwork">;
  /** For the debug window. */
  lastTries?(): Try[];
  happened?(): Happening[];
};

export const SAMPLE_RATE = 16_000;
/** 100 ms of 16-bit sound. */
export const SAMPLES_IN_FRAME = 1_600;

export function toBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => view.setInt16(i * 2, sample, true));
  return btoa(String.fromCharCode(...bytes));
}

export function fromBase64(pcm: string): Float32Array {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(bytes.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32_768;
  return samples;
}

export function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return prefix + "-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
