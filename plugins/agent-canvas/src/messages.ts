// What the Mac and the page say to each other. The same over the link and, as a stopgap, over Cast.

/** The page takes it for its own only with this name. Google wants the beginning. */
export const NAMESPACE = "urn:x-cast:agent-canvas";

export const STATES = ["in-progress", "blocked", "next", "done"] as const;
export type State = (typeof STATES)[number];

/** All that leaves the Mac about a task. */
export type Task = { number: number; title: string; state: State };

export type Board = {
  v: 1;
  type: "canvas.tasks";
  /** Rises with each change. */
  revision: number;
  title: string;
  tasks: Task[];
  /** How many there are of each kind; `tasks` may hold fewer. */
  counts: Record<State, number>;
};

/** How far the page has come, in this order. */
export const STAGES = [
  "page",
  "receiver",
  "code",
  "keys",
  "searching",
  "connecting",
  "connected",
  "over-cast",
  "problem",
] as const;
export type Stage = (typeof STAGES)[number];

export type ToPage =
  | Board
  /** The Mac has taken the choice and told the session. */
  | { v: 1; type: "canvas.taken"; number: number }
  /** Only over Cast or from this Mac's own address, never over the link. */
  | ({ v: 1; type: "canvas.room" } & Room);

export type Room = { code: string; brokers?: string[]; stun?: string[] };

export type FromPage =
  | { v: 1; type: "canvas.stage"; stage: Stage; ms: number; detail?: string }
  /** `ratio`: device pixels for each pixel of the page. `chrome`: its version. */
  | {
      v: 1;
      type: "canvas.shown";
      revision: number;
      width: number;
      height: number;
      ratio: number;
      chrome?: number;
    }
  | { v: 1; type: "canvas.chosen"; number: number }
  /** Whether the tasks shall come over Cast, because there is no direct connection. */
  | { v: 1; type: "canvas.over-cast"; on: boolean };
