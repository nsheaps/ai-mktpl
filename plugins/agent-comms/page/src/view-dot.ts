// The circle of a participant: a ring that says whether they are heard, and a ball in it that
// follows their voice.

import type { Call } from "./call.ts";
import { make, setText } from "./dom.ts";
import type { Person } from "./frames.ts";
import { icon } from "./message-box.ts";

/** heard: green. joining: amber, turning, also for an agent that is compacting or restarting.
 *  waiting: amber, dotted. muted: grey, with a crossed-out microphone: connected, and nobody is meant to
 *  hear them. off: grey, dashed: no sound, such as in the chat only. Only the first has a ball. */
export type Ring = "heard" | "joining" | "waiting" | "muted" | "off";
export type Look = { ring: Ring; word: string };

/** A microphone with a line across it. */
const MIC_OFF =
  "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5.5 11h2a4.5 4.5 0 0 0 9 0h2a6.5 6.5 0 0 1-5.5 6.4V21h-2v-3.6A6.5 6.5 0 0 1 5.5 11zM4.3 2.9l16.8 16.8-1.4 1.4L2.9 4.3z";

/** After so long without an answer, probably nobody is there. */
export const NO_ANSWER_MS = 6_000;
/** A session that is there gets through within this time, or the networks don't allow it. */
export const LONG_SEARCH_MS = 18_000;
/** Quieter than this is a room and not a voice. */
const VOICE = 0.01;
/** Between two words somebody is still talking. */
const PAUSE_MS = 700;
/** Quickly up and slowly down looks like a voice. */
const UP = "70ms";
const DOWN = "320ms";

/** The ball's size from 0 to 1. The loudest 30 percent only fill the last sliver at the ring. */
export function sizeOf(level: number): number {
  const loud = Math.min(1, Math.sqrt(Math.max(0, level)) * 1.6);
  return 1 - (1 - loud) ** 2;
}

/** The user's own circle. Green has to be true: it's never shown when nobody can hear them. */
export function ownLook(call: Call, now = Date.now()): Look {
  const long = call.phase === "searching" && now - call.phaseSince > NO_ANSWER_MS;
  if (call.nobody) return { ring: "waiting", word: "microphone off" };
  if (long || call.phase === "failed" || call.phase === "refused")
    return { ring: "waiting", word: "waiting" };
  if (call.phase !== "in" || call.hubGone) return { ring: "joining", word: "joining" };
  if (call.mic === "muted") return { ring: "muted", word: "muted" };
  const { microphone } = call.sound;
  if (!["off", "asking", "on"].includes(microphone) || call.micDead) {
    return { ring: "off", word: "no microphone" };
  }
  if (call.opening) return { ring: "joining", word: "opening" };
  // Also while the browser asks for the microphone, or holds the sound back until a press: then the
  // page records nothing.
  if (microphone !== "on" || call.sound.silent) return { ring: "off", word: "microphone off" };
  // The switch below says that it is push to talk, and the large word "Microphone off".
  if (call.mic === "push") return { ring: call.chat ? "off" : "muted", word: "muted" };
  return { ring: "heard", word: "" };
}

const GONE = "not connected";

/** As long as the hub waits for a session that restarts. */
const RESTART_MS = 5 * 60_000;

/** Why somebody else can't hear the user just now. Empty: they can. A restart the page knows of
 *  stays "restarting", also if the connection goes with it. A hub that is ended takes the
 *  connection along without a word: that looks like a lost network, so it is only "reconnecting". */
export function awayBecause(call: Call, { kind }: Person, now = Date.now()): string {
  const agent = kind === "agent";
  if (call.phase === "in" && !call.hubGone) {
    const { state } = call;
    return agent && state?.session === "restarting" && !state.cannotAnswer ? "restarting" : "";
  }
  if (call.phase === "refused") return GONE;
  if (agent && call.restartSince && now - call.restartSince < RESTART_MS) return "restarting";
  // After a minute the page has given up as well.
  return call.deaf || call.noCall ? GONE : "reconnecting";
}

export function otherLook(person: Person, away: string, doing: string): Look {
  if (away) return { ring: away === GONE ? "off" : "joining", word: away };
  // Compacting turns just as joining does. Until it's over, "talking" isn't shown.
  if (person.kind === "agent")
    return { ring: person.state === "compacting" ? "joining" : "heard", word: doing };
  if (person.mic === "muted") return { ring: "muted", word: "muted" };
  if (person.mic === "push") return { ring: "muted", word: "push to talk" };
  return { ring: "heard", word: "" };
}

/** Draws the circle and the word below the name. */
export class Dot {
  private ring: HTMLElement;
  private doing: HTMLElement;
  private now: Look = { ring: "joining", word: "" };
  private state = "";
  private size = 0;
  private heardAt = 0;

  constructor(private element: HTMLElement) {
    this.ring = element.querySelector(".dot")!;
    this.doing = element.querySelector(".doing")!;
    this.ring.append(make("span", { class: "ball" }), icon(MIC_OFF));
  }

  look(look: Look, state = ""): void {
    this.now = look;
    this.state = state;
    this.ring.dataset.ring = look.ring;
    this.draw();
  }

  /** Called often, with the loudness of this person's sound. */
  level(level: number): void {
    if (level > VOICE) this.heardAt = Date.now();
    const size = sizeOf(level); // Also while the ball is hidden, so that it comes back in its size.
    if (size !== this.size) {
      this.element.style.setProperty("--pace", size > this.size ? UP : DOWN);
      this.element.style.setProperty("--level", size.toFixed(2));
      this.size = size;
    }
    this.draw();
  }

  private draw(): void {
    const talking = this.now.ring === "heard" && Date.now() - this.heardAt < PAUSE_MS;
    this.ring.classList.toggle("talking", talking);
    setText(this.doing, talking ? "talking" : this.now.word);
    this.doing.dataset.state = talking ? "talking" : this.state || this.now.ring;
  }
}
