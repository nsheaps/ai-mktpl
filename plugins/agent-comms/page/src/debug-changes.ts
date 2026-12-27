// The last changes of the call, for the debug window. Starts anew with each load of the page, except
// for the lines about the page out of sight.

import type { Call } from "./call.ts";
import { connectionIs, deviceIs, microphoneIs, sessionIs, speechIs } from "./debug-facts.ts";
import { SoundNotes, type Why } from "./sound-notes.ts";
import { loadSeen, MOST_SEEN, saveSeen } from "./storage.ts";

export type Changed = { n: number; at: number; text: string };

const MOST = 50;
/** So that noise, which makes a reply quieter each time, doesn't push out all the rest. */
const MOST_WHILE_HIDDEN = 10;

const trackIs = (track?: MediaStreamTrack) =>
  !track ? "none" : track.readyState === "ended" ? "ended" : track.muted ? "muted" : "live";

/** It writes down only the words of `debug-facts.ts`, never a text that came from elsewhere. What
 *  the session is doing isn't among them: it changes so often that nothing else would be left. */
export class DebugChanges {
  private list: Changed[] = [];
  private last = new Map<string, string>();
  private next = 0;
  private lines = loadSeen();
  readonly notes: SoundNotes;

  constructor(private call: Call) {
    this.notes = new SoundNotes(call);
    for (const { at, text } of this.lines) this.add(text, at);
    call.onChange(() => this.look());
    call.onReply = (what, doubts) => this.reply(what, doubts);
    call.sound.onTone = (tone, fate) => {
      const { state } = call.sound.now;
      const text = `Tone "${tone}": ${fate}, sound ${state}`;
      // After the reload the window begins anew.
      if (fate === "before a reload") this.keep(text);
      else this.add(text);
    };
    this.look();
  }

  private look(): void {
    const { call } = this;
    this.note("Connection", connectionIs(call));
    this.note("Session in the call", sessionIs(call));
    this.note("Speech", speechIs(call));
    this.note("Microphone", microphoneIs(call));
    this.notes.look();
    this.lookWhileHidden();
  }

  private hidden?: {
    at: number;
    clock: number;
    is: string;
    volume: number;
    more: number;
  };

  /** The page goes out of sight or comes back. Each time a line, also if nothing else has changed:
   *  the sound can get quieter then, and this tells whether the page or the browser did it. */
  seen(isHidden: boolean): void {
    if (!this.call.inCall) return;
    const before = isHidden ? undefined : this.hidden;
    const { clock, volume } = this.call.sound.now;
    this.hidden = isHidden
      ? { at: Date.now(), clock, is: this.devices(), volume, more: MOST_WHILE_HIDDEN }
      : undefined;
    const { hidden } = this;
    if (hidden)
      setTimeout(() => this.hidden === hidden && this.line("still hidden", "tick", hidden), 5_000);
    if (isHidden) this.line("hidden", "hidden");
    else this.line("in front", "shown", before);
  }

  /** In front it stands in the window, but doesn't push out what is kept about hiding. */
  private reply(what: "begin" | "end", doubts: string[]): void {
    const { hidden } = this;
    this.notes.reply(what, hidden);
    const doubt = doubts.length > 0 ? ` (against it: ${doubts.join(" and ")})` : "";
    const text = this.describe(
      what === "begin" ? "a reply begins" : `a reply ends${doubt}`,
      hidden,
    );
    if (!hidden) this.add(text);
    else if (hidden.more-- > 0) this.keep(text);
  }

  private line(what: string, why: Why, since?: { at: number; clock: number }): void {
    this.notes.add(why, since);
    this.keep(this.describe(what, since));
  }

  private describe(what: string, since?: { at: number; clock: number }): string {
    const { state, clock, delay, volume, playing, faint, file } = this.call.sound.now;
    const seconds = (value: number) => `${value.toFixed(1)} s`;
    const parts = [`Page: ${what}`];
    if (since) {
      parts.push(`after ${seconds((Date.now() - since.at) / 1000)}`);
      parts.push(`its sound ran ${seconds(clock - since.clock)} of that`);
    }
    parts.push(`sound ${state}`, `delay ${Math.round(delay * 1000)} ms`);
    parts.push(`volume ${Math.round(volume * 100)} %`, playing ? "a reply is playing" : "no reply");
    if (faint) parts.push("with the faint sound");
    const { trying } = this.call.sound;
    if (trying !== "none")
      parts.push(`trying ${trying}, its file ${file ? "runs" : "doesn't run"}`);
    return [...parts, this.devices()].join(", ");
  }

  /** The volume or the devices change. */
  private lookWhileHidden(): void {
    const { hidden } = this;
    if (!hidden) return;
    const { volume } = this.call.sound.now;
    const is = this.devices();
    let why: Why | undefined;
    if (is !== hidden.is) why = "devices";
    else if (volume !== hidden.volume) why = "volume";
    Object.assign(hidden, { volume, is });
    if (why && hidden.more-- > 0) this.line("while hidden", why, hidden);
  }

  private devices(): string {
    const { sound } = this.call;
    const name = deviceIs(sound.microphoneName);
    return [
      `microphone ${trackIs(sound.now.track)}${name && ` (${name})`}`,
      `output ${deviceIs(sound.speakerName) || "the standard one"}`,
      `to choose from: ${sound.microphones.length} and ${sound.speakers.length}`,
    ].join(", ");
  }

  private note(what: string, is: string | undefined): void {
    if (!is || this.last.get(what) === is) return;
    this.last.set(what, is);
    this.add(`${what}: ${is}`);
  }

  /** The user may look only after a reload. */
  private keep(text: string): void {
    const at = Date.now();
    this.lines = [...this.lines, { at, text }].slice(-MOST_SEEN);
    saveSeen(this.lines);
    this.add(text, at);
  }

  /** The last ones to send to the session, the oldest first. The last hiding is there as a whole:
   *  its first line is the one the others are compared with. */
  lastSeen(): string {
    const hidden = this.lines.findLastIndex(({ text }) => text.startsWith("Page: hidden"));
    const eighth = Math.max(0, this.lines.length - 8);
    return this.lines
      .slice(hidden < 0 ? eighth : Math.min(hidden, eighth))
      .map(({ at, text }) => `${new Date(at).toLocaleTimeString()} ${text}`)
      .join("\n");
  }

  private add(text: string, at = Date.now()): void {
    this.list.push({ n: this.next++, at, text });
    if (this.list.length > MOST) this.list.shift();
  }

  newestFirst(): Changed[] {
    return [...this.list].reverse();
  }
}
