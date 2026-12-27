// What the debug window says, and what of it goes into the copy.
//
// The copy is given to others, so it only takes known words, numbers and versions. Everything that
// comes from outside as free text is replaced there: a filter for what is forbidden would always
// miss something.

import { fullness } from "./context.ts";
import type { LinkNumbers } from "../../link/browser/numbers.ts";
import { NO_MEETING_POINT, NO_WAY, type Call } from "./call.ts";
import type { DebugChanges } from "./debug-changes.ts";
import { kindOf } from "./devices.ts";
import { lookUp } from "./dom.ts";
import type { Link, Person } from "./frames.ts";
import type { MicrophoneState } from "./sound.ts";
import { VERSION } from "./version.ts";

/** `copied` stands in the copy in place of `text`. */
export type Fact = { key: string; label: string; text: string; copied?: string };
export type Section = { id: string; title: string; copied?: string; facts: Fact[] };

export type Measured = LinkNumbers & {
  /** How much the delay differs from one measurement to the next. */
  variesMs?: number;
  sentRate?: number;
  receivedRate?: number;
};

const OTHER = "another one";
const MODEL = /^(Claude )?(Fable|Opus|Sonnet|Haiku)( \d{1,2}(\.\d{1,2})?)?$/;
const KNOWN_VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const ENGINES = ["parakeet", "whisper"];
const VOICES = ["phonon:Imogen", "mac:Daniel", "mac:Samantha"];

const PHASES: Record<string, string> = {
  out: "not in a call",
  searching: "searching",
  connecting: "connecting",
  connected: "connected",
  joining: "joining the call",
  in: "connected",
  lost: "lost",
  failed: "no direct connection",
  refused: "refused",
};
const REASONS: Record<string, string> = {
  [NO_WAY]: "no direct way",
  [NO_MEETING_POINT]: "the meeting point can't be reached",
};
const SESSION: Record<string, string> = {
  here: "yes",
  restarting: "restarting",
  nobody: "no",
};
const SPEECH: Record<string, string> = {
  ready: "ready",
  starting: "starting",
  down: "not running",
};
const DOING: Record<string, string> = {
  idle: "idle",
  working: "working",
  compacting: "compacting",
  "needs-user": "needs you",
};

/** Words of this page only, so they may be kept and copied. */
export const connectionIs = (call: Call): string => {
  if (call.hubGone) return "the program on the Mac is restarting";
  if (call.quiet) return "faltering";
  const reason = call.reason && (lookUp(REASONS, call.reason) ?? "another reason");
  const phase = lookUp(PHASES, call.phase) ?? "";
  return reason ? `${phase}, ${reason}` : phase;
};
export const sessionIs = (call: Call) => lookUp(SESSION, call.state?.session);
export const speechIs = (call: Call) => lookUp(SPEECH, call.state?.speech);

/** Every state must be here, or the types don't fit: a new one would else be called "on". */
const NOT_ON: Record<Exclude<MicrophoneState, "on" | "off">, string> = {
  asking: "waiting for the browser",
  stopped: "the system gives no sound",
  refused: "not allowed by the browser",
  blocked: "blocked by the system",
  busy: "doesn't start, perhaps in use by another program",
  none: "none found",
  unable: "the browser offers none",
};

export function microphoneIs(call: Call): string {
  const { microphone } = call.sound;
  if (!call.inCall || microphone === "off") return "off";
  if (microphone !== "on") return NOT_ON[microphone];
  if (call.micDead) return NOT_ON.stopped;
  if (call.muted) return call.sound.isReleased ? "closed, muted" : "off, muted";
  if (call.nobody) return "off, nobody is listening";
  if (call.sound.isReleased) return "closed until you hold to talk";
  return call.push ? "on while you hold to talk" : "on";
}

/** A line without a value is left out. */
function facts(...lines: (Fact | [string, string | undefined] | undefined)[]): Fact[] {
  return lines.flatMap((line) => {
    if (!line) return [];
    if (!Array.isArray(line)) return [line];
    const [label, text] = line;
    return text ? [{ key: label, label, text }] : [];
  });
}

/** Text from outside: the window shows it, the copy only if it is known. */
function outside(label: string, text: unknown, known: (text: string) => boolean): Fact | undefined {
  if (typeof text !== "string" || !text) return undefined;
  return { key: label, label, text, ...(known(text) ? {} : { copied: OTHER }) };
}

function lasted(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.map((part) => String(part).padStart(2, "0")).join(":");
}

const time = (at: number) => new Date(at).toLocaleTimeString();
const ms = (value?: number) => (value === undefined ? undefined : `${Math.round(value)} ms`);
/** Of all that goes over the connection; sound is by far the most of it. */
const rate = (value?: number) => (value === undefined ? undefined : `${Math.round(value)} kbit/s`);

/** A headset with Bluetooth needs longer. Only Chrome on Android names the kind. */
const through = (name: string) => (kindOf(name) === "bluetooth" ? ", with Bluetooth" : "");

function callFacts(call: Call, measured?: Measured): Fact[] {
  const { sound, outbox, numbers } = call;
  const shown = call.transcript.shown().length;
  return facts(
    ["Connection", connectionIs(call)],
    ["For", call.inCall ? lasted(Date.now() - call.phaseSince) : undefined],
    ["Came back", `${Math.max(0, numbers.joins - 1)} times`],
    ["Route", measured?.route],
    ["Delay, there and back", ms(measured?.delayMs)],
    ["Delay varies by", ms(measured?.variesMs)],
    ["Sent", rate(measured?.sentRate)],
    ["Received", rate(measured?.receivedRate)],
    ["Session in the call", sessionIs(call)],
    ["Last words", numbers.lastWords ? time(numbers.lastWords) : undefined],
    [
      "From words to reply",
      numbers.toReply ? `${(numbers.toReply / 1000).toFixed(1)} s` : undefined,
    ],
    [
      "Microphone opened in",
      numbers.micOpening
        ? `${(numbers.micOpening / 1000).toFixed(2)} s, up to the first sound${through(sound.microphoneName)}`
        : undefined,
    ],
    [
      "Loudspeaker",
      call.chat
        ? "off, chat only"
        : sound.silent
          ? "waits for a press"
          : sound.isPlaying
            ? "playing"
            : "quiet",
    ],
    ["Sound recorded", `${((outbox.last + 1) / 10).toFixed(1)} s`],
    ["Of it not worked out", `${(outbox.waiting().length / 10).toFixed(1)} s`],
    ["Messages shown", String(shown)],
    ["Replies not heard, so not shown", String(call.transcript.sorted().length - shown)],
  );
}

const isKnown = (device: string) => !["other", "unknown"].includes(kindOf(device));

/** For lines that are copied as they are. */
export const deviceIs = (name: string) => (!name || isKnown(name) ? name : OTHER);

function microphoneFacts(call: Call): Fact[] {
  const { sound } = call;
  const { treatment, microphone } = sound;
  // Newer browsers name the kind of echo removal instead of "true".
  const isOn = (value: unknown) => (value === undefined ? undefined : value ? "on" : "off");
  return facts(
    ["State", microphoneIs(call)],
    outside("Microphone", sound.microphoneName, isKnown),
    ["Microphones to choose from", String(sound.microphones.length)],
    outside("Output", sound.speakerName || "the standard one", (text) =>
      ["the standard one"].includes(text),
    ),
    ["Output can be chosen", sound.canChooseSpeaker ? "yes" : "no"],
    ["Outputs to choose from", String(sound.speakers.length)],
    ["Sound try", sound.trying === "none" ? "none, as always" : sound.trying],
    ["Media file", sound.now.file ? "runs" : undefined],
    ["Echo removal", isOn(treatment?.echoCancellation)],
    ["Noise removal", isOn(treatment?.noiseSuppression)],
    ["Even volume", isOn(treatment?.autoGainControl)],
    // Only while sound comes: the call keeps the last value. As large as the circle shows it.
    [
      "Loudness",
      call.inCall && microphone === "on"
        ? `${Math.round(Math.min(1, Math.sqrt(call.micLevel) * 1.6) * 100)} %`
        : undefined,
    ],
  );
}

function sessionFacts(call: Call, person: Person): Fact[] {
  const { state } = call;
  const one = (list: string[]) => (text: string) => list.includes(text);
  return facts(
    ["Doing", lookUp(DOING, person.state)],
    outside("Model", person.model, (text) => MODEL.test(text)),
    outside("Effort", person.effort, one(EFFORTS)),
    ["Context", fullness(person.context)?.words.replace("Context: ", "")],
    ["Can answer", state?.cannotAnswer ? "no" : undefined],
    ["Speech", speechIs(call)],
    outside("Speech recognition", state?.engine, one(ENGINES)),
    outside("Voice", state?.voice, one(VOICES)),
    outside("Remark about speech", state?.speechText, () => false),
  );
}

/** Tries for a connection and what the browser did with the page, the newest first. */
function connectionFacts(link: Pick<Link, "lastTries" | "happened">): Fact[] {
  const seconds = (value: number) => `${(value / 1000).toFixed(1)} s`;
  const tries = (link.lastTries?.() ?? []).map(({ at, result, ms, beside, here, there }) => ({
    at,
    text: [
      `${beside ? "second try beside it" : "try"}: ${result}`,
      ...(result === "waiting" ? [] : [seconds(ms)]),
      ...(here ? [`here ${here}`] : []),
      ...(there ? [`there ${there}`] : []),
    ].join(", "),
  }));
  const happened = (link.happened?.() ?? []).map(({ at, what, ms }) => ({
    at,
    text: ms === undefined ? what : `${what} for ${seconds(ms)}`,
  }));
  return [...tries, ...happened]
    .sort((a, b) => b.at - a.at)
    .map(({ at, text }, i) => ({ key: `${at} ${i}`, label: time(at), text }));
}

/** The newest first. */
const joiningFacts = ({ failed }: Call): Fact[] =>
  failed.shown
    .map(({ at, stage, reason, times }, i) => ({
      key: String(i),
      label: time(at),
      text: `${stage}: ${reason.replaceAll("-", " ")}${times > 1 ? `, ${times} times in a row` : ""}`,
    }))
    .reverse();

export function debugSections(
  call: Call,
  changes: DebugChanges,
  measured?: Measured,
  newest?: string,
  link: Pick<Link, "lastTries" | "happened"> = {},
): Section[] {
  const connection = connectionFacts(link);
  const sessions = (call.state?.people ?? []).filter(({ kind }) => kind === "agent");
  return [
    { id: "call", title: "Call", facts: callFacts(call, measured) },
    { id: "microphone", title: "Your microphone", facts: microphoneFacts(call) },
    ...sessions.map((person, i) => ({
      id: `session ${person.id}`,
      title: person.name || `Session ${i + 1}`,
      copied: `Session ${i + 1}`,
      facts: sessionFacts(call, person),
    })),
    {
      id: "page",
      title: "Page",
      facts: facts(
        ["Version", VERSION],
        ["Newest version", newest && KNOWN_VERSION.test(newest) ? newest : undefined],
      ),
    },
    ...(call.failed.shown.length > 0
      ? [{ id: "joining", title: "Failed tries to join", facts: joiningFacts(call) }]
      : []),
    ...(connection.length > 0
      ? [{ id: "connection", title: "Connection", facts: connection }]
      : []),
    {
      id: "changes",
      title: "Last changes",
      facts: changes.newestFirst().map(({ n, at, text }) => ({
        key: String(n),
        label: time(at),
        text,
      })),
    },
  ];
}

export function copyText(sections: Section[]): string {
  return sections
    .map(({ title, copied, facts }) => {
      const lines = facts.map((fact) => `${fact.label}: ${fact.copied ?? fact.text}`);
      return [copied ?? title, ...lines].join("\n");
    })
    .join("\n\n");
}
