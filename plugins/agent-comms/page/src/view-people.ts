// Who is in the call, what they are doing, and the microphone.

import { NO_MEETING_POINT, NO_WAY, type Call } from "./call.ts";
import type { Colors } from "./colors.ts";
import { fullness } from "./context.ts";
import { copy, get, lookUp, make, setText, small } from "./dom.ts";
import type { Person } from "./frames.ts";
import { IN_THE_CALL, KEPT, nobodyHears, NOTICE, NOW, SESSION, STATUS, WAKE } from "./notices.ts";
import { awayBecause, Dot, LONG_SEARCH_MS, NO_ANSWER_MS, otherLook, ownLook } from "./view-dot.ts";
import { openDebugAt } from "./view-window.ts";

const NO_SIGN_MS = 60_000;
const LASTS_MS = 1_000;
/** So long the page says that the button has to be held again. */
const TOO_SOON_MS = 8_000;
/** Between two words it goes on saying that it hears them. */
const LOUD_LASTS_MS = 600;
/** A screen reader's press and the click that belongs to it come within this time. */
const PRESS_MS = 500;
const EFFORT: Record<string, string> = { low: "LOW", medium: "MED", high: "HIGH" };
const DOING = {
  idle: "idle",
  working: "working",
  compacting: "compacting",
  "needs-user": "needs you",
};

const named = (text: string, call: Call) => text.replace(SESSION, () => call.sessionName);

/** Where it can be the reason, the sentence says what to allow. */
export function statusText(call: Call, now = Date.now()): string {
  const text = named(statusOf(call, now), call);
  const isStuck =
    ["searching", "connecting", "failed"].includes(call.phase) &&
    call.tryingSince > 0 &&
    now - call.tryingSince > NO_ANSWER_MS;
  return text + (isStuck && call.networkIsBlocked ? STATUS.networkBlocked : "");
}

const nobodyText = (call: Call) => (call.sessionWasHere ? STATUS.left : STATUS.nobody);

function statusOf(call: Call, now: number): string {
  const kept = call.listening ? KEPT : "";
  const long = now - call.phaseSince > LONG_SEARCH_MS;
  if (call.hubGone) {
    return STATUS.hubGone + kept;
  }
  switch (call.phase) {
    case "out":
      return "";
    case "searching":
      if (call.reason === NO_MEETING_POINT) return STATUS.notReached + kept;
      // It was there a moment ago, so it gets more time before the page says that nobody is.
      if (call.reason === NO_WAY && !long) return STATUS.noDirectWay + kept;
      if (now - call.phaseSince > NO_ANSWER_MS) return STATUS.nobodyAnswers + kept;
      return call.isMeeting ? STATUS.meeting : STATUS.looking;
    case "connecting":
      if (call.reason === NO_WAY) return STATUS.noDirectWay + kept;
      return long ? STATUS.notYet : STATUS.connecting;
    case "joining":
      if (call.noCall) return nobodyText(call);
      if (call.taken) return STATUS.taken;
      return now - call.phaseSince > NO_ANSWER_MS ? STATUS.noAnswer : STATUS.joining;
    case "lost":
      return STATUS.lost + kept;
    case "failed":
      // A session that is there answers the next try within 20 seconds, and that is "connecting".
      return (
        (now - call.phaseSince > NO_SIGN_MS ? STATUS.nobodyAnswers : STATUS.noDirectWay) + kept
      );
    case "refused":
      return (call.refusal || STATUS.refused) + STATUS.stillTrying;
    default:
      if (call.quiet) return STATUS.faltering;
      if (!call.state) return STATUS.connected;
      if (cannotAnswer(call)) return STATUS.cannotAnswer;
      if (call.state.session === "restarting") return STATUS.restarting;
      if (call.state.session === "nobody") return nobodyText(call);
      return STATUS.connected;
  }
}

/** What is going on in a call where everything works. */
function nowText(call: Call): string {
  const { sound, state } = call;
  if (statusText(call) !== STATUS.connected || !state) return "";
  if (call.chat && !call.held) return NOW.chat;
  if (state.speech !== "ready") return "";
  if (call.opening) return NOW.opening;
  // The browser holds the sound back until a press: nothing is heard, on either side.
  if (sound.isPlaying && !sound.silent) return NOW.speaking;
  if (call.mic === "muted") return NOW.muted;
  if (call.mic === "push" || sound.microphone !== "on" || sound.silent || call.micDead)
    return NOW.off;
  const hears = call.live.has(call.me) || Date.now() - call.loudAt < LOUD_LASTS_MS;
  return hears ? NOW.hearing : NOW.listening;
}

/** Somebody has to restart the session's tools in its terminal. */
const cannotAnswer = (call: Call) =>
  call.phase === "in" && !call.hubGone && !call.quiet && !call.deaf && !!call.state?.cannotAnswer;

function noticeText(call: Call): string {
  const about = call.phase === "in" ? call.state?.speechText : "";
  const hush = !call.hushed || call.chat ? "" : call.spokeHushed ? NOTICE.voiceOff : NOTICE.quiet;
  return [hush, problemText(call), about].filter(Boolean).join(" ");
}

function problemText(call: Call): string {
  if (call.deaf) {
    // With chat only nothing was recorded anyway, unless there was something said.
    const isNews = !call.chat || call.held || call.outbox.anyLoud;
    return isNews ? NOTICE.deaf : "";
  }
  if (call.nobody && cannotAnswer(call)) return ""; // It is said beside the command.
  if (call.nobody) return NOTICE.nobody;
  if (call.mutedByWait) return NOTICE.waited;
  const { microphone } = call.sound;
  if (microphone === "stopped") return NOTICE.micStopped;
  if (microphone === "none") return NOTICE.noMic;
  if (microphone === "busy") return NOTICE.micBusy;
  if (microphone === "refused") return NOTICE.micRefused;
  if (microphone === "blocked") return NOTICE.micBlocked;
  if (microphone === "unable") return NOTICE.micUnable;
  if (call.micDead) return NOTICE.micDead;
  if (call.micSlow) return NOTICE.micSlow;
  if (Date.now() - call.tooSoonAt < TOO_SOON_MS) return NOTICE.tooSoon;
  // With chat only nobody expects to be heard, unless the button is held.
  const unheard = call.chat && !call.held ? "" : nobodyHears(call);
  if (unheard) return unheard;
  if (call.state?.speech === "down") {
    return NOTICE.speechDown;
  }
  if (call.state?.speech === "starting") return NOTICE.speechStarts;
  return call.workingOutWords ? NOTICE.lastWords : "";
}

/** "Opus 5.6 / MED / 212k of 1M". If it doesn't fit, it breaks before the context. */
function modelLine(): HTMLElement {
  const context = make("span", { class: "context" });
  context.setAttribute("aria-hidden", "true"); // It is said in words.
  const said = make("span", { class: "only-said" });
  return make("span", { class: "model" }, make("span", { class: "which" }), " ", context, said);
}

/** What isn't known leaves no gap and no word. */
function fillModel(line: HTMLElement, { model, effort, context }: Person): void {
  const part = (name: string) => line.querySelector<HTMLElement>("." + name)!;
  const strength = effort && (lookUp(EFFORT, effort) ?? effort.toUpperCase());
  const which = model ? [model, strength].filter(Boolean).join(" / ") : "";
  const full = fullness(context);
  setText(part("which"), which);
  setText(part("context"), full ? (which ? "/ " : "") + full.text : "");
  setText(part("only-said"), full?.words ?? "");
  line.title = full?.words ?? "";
  line.hidden = !which && !full;
}

export class PeopleView {
  private list = get("people");
  private me = get("me");
  private mute = get<HTMLButtonElement>("mute");
  private hold = get<HTMLButtonElement>("hold");
  private wake = get<HTMLButtonElement>("wake");
  private others = new Map<string, HTMLElement>();
  private dots = new WeakMap<HTMLElement, Dot>();
  private name = "";
  private now = "";
  private nowSince = 0;

  constructor(
    private call: Call,
    private colors: Colors,
  ) {
    get("copy-command").onclick = () => copy("/mcp reconnect all", get("command-copied"));
    this.dots.set(this.me, new Dot(this.me));
    this.mute.onclick = () => call.setMuted(!call.muted);
    this.wake.onclick = () => void call.sound.start();
    this.listenForHold();
    this.placeNow();
    small().addEventListener("change", () => this.placeNow());
    setInterval(() => this.draw(), 1_000);
  }

  get nameNow(): string {
    return this.name;
  }

  setName(name: string): void {
    this.name = name;
  }

  /** On a computer it is under the circles, on a phone at the top. */
  private placeNow(): void {
    const both = [get("now"), get("here")];
    if (small().matches) get("status").after(...both);
    else this.me.querySelector(".buttons")!.before(...both);
  }

  /** The word for what is going on takes the place of "Connected". */
  private drawNow(): void {
    const text = nowText(this.call);
    get("status").classList.toggle("only-said", text !== "");
    setText(get("now"), text);
    const here = text && this.call.state?.session === "here";
    setText(get("here"), here ? named(IN_THE_CALL, this.call) : "");
    if (text !== this.now) this.nowSince = Date.now();
    this.now = text;
    // For a screen reader only what lasts, not every flicker.
    if (Date.now() - this.nowSince >= LASTS_MS) setText(get("now-said"), text);
  }

  draw(): void {
    const { call } = this;
    setText(get("status"), statusText(call));
    this.drawNow();
    setText(get("notice"), noticeText(call));
    this.drawRevive();
    const simpler = call.phase === "in" && call.state?.engine === "whisper";
    setText(get("simpler"), simpler ? "Simpler speech recognition is running" : "");
    get("notice").classList.toggle("large", call.hushed && call.spokeHushed && !call.chat);
    this.drawWake();
    const people = call.state?.people ?? [];
    const self = people.find((person) => person.id === call.me);
    this.fill(this.me, { id: "", kind: "person", name: self?.name ?? this.name, mic: call.mic });
    const rest = people.filter((person) => person !== self);
    for (const [id, element] of this.others) {
      if (rest.some((person) => person.id === id)) continue;
      element.remove();
      this.others.delete(id);
    }
    for (const person of rest) {
      let element = this.others.get(person.id);
      if (!element) {
        element = make("li", {}, this.circle(person), make("span", { class: "name" }));
        element.append(make("span", { class: "doing" }), modelLine());
        this.others.set(person.id, element);
        this.dots.set(element, new Dot(element));
        this.list.append(element);
      }
      this.fill(element, person);
    }
    this.mute.setAttribute("aria-pressed", String(call.muted));
    setText(this.mute, call.muted ? "Unmute" : "Mute");
    setText(get("mode-name"), call.chat ? NOW.chat : call.push ? "Push to talk" : "Open mic");
    get<HTMLInputElement>("mode-switch").disabled = call.chat; // Not seen then, and keeps its place.
    this.mute.hidden = call.push; // On a phone both have the same place and size.
    this.hold.hidden = !call.push;
    this.hold.setAttribute("aria-pressed", String(call.held));
    const held = call.opening ? NOW.opening : "Let go when you are done";
    setText(this.hold, call.held ? held : "Hold to talk");
  }

  /** A press on that of a session shows what is known about it. */
  private circle({ id, kind }: Person): HTMLElement {
    if (kind === "agent") {
      const button = make("button", { type: "button", class: "dot" });
      button.onclick = () => openDebugAt(id);
      return button;
    }
    const circle = make("span", { class: "dot" });
    circle.setAttribute("aria-hidden", "true");
    return circle;
  }

  /** One large button if the browser wants a press. */
  private drawRevive(): void {
    get("revive").hidden = !cannotAnswer(this.call);
    if (get("revive").hidden) return setText(get("command-copied"), "");
    setText(
      get("kept"),
      this.call.nobody
        ? "Your microphone is off until then. What you type is kept."
        : "What you say is kept.",
    );
  }

  private drawWake(): void {
    const { sound, inCall } = this.call;
    const ask = sound.canAskAgain;
    this.wake.hidden = !inCall || !(sound.wantsPress || ask);
    this.wake.classList.toggle("beside", !sound.wantsPress); // Its notice says what to do first.
    const open = this.call.mic === "open";
    const first = open ? WAKE.heard : WAKE.sound;
    const again = open ? WAKE.heardAgain : WAKE.again;
    const silent = sound.hasPlayed ? again : first;
    setText(this.wake, sound.wantsPress ? (ask ? WAKE.both : silent) : WAKE.microphone);
  }

  private fill(element: HTMLElement, person: Person): void {
    const part = (name: string) => element.querySelector<HTMLElement>("." + name)!;
    if (person.name) {
      const hue = this.colors.hue(person.name, element === this.me);
      element.style.setProperty("--hue", String(hue));
    }
    const own = element === this.me;
    const away = own ? "" : awayBecause(this.call, person);
    const name = person.name || (own ? "You" : person.kind === "agent" ? "Claude" : "");
    setText(part("name"), name);
    if (person.kind === "agent")
      part("dot").setAttribute("aria-label", `Show ${name} in the debug window`);
    part("name").title = name;
    const look = own
      ? ownLook(this.call)
      : otherLook(person, away, lookUp(DOING, person.state) ?? "");
    this.dots.get(element)!.look(look, away ? "" : person.state);
    const model = element.querySelector<HTMLElement>(".model");
    if (model) fillModel(model, person);
  }

  /** The dots follow the real sound. Called often, so it changes nothing else. */
  drawLevels(): void {
    const show = (element: HTMLElement, level: number) => this.dots.get(element)!.level(level);
    this.drawNow();
    show(this.me, this.call.micLevel);
    for (const [id, element] of this.others) {
      const agent = this.call.state?.people.find((person) => person.id === id)?.kind === "agent";
      show(element, agent ? this.call.replyLevel : 0);
    }
  }

  private listenForHold(): void {
    const { call, hold } = this;
    let pointer: number | undefined;
    /** The last press with a pointer, and whether the button was held before it. */
    let press = { at: -Infinity, held: false };
    hold.onpointerdown = (event) => {
      if (event.button !== 0 || pointer !== undefined) return;
      pointer = event.pointerId;
      press = { at: Date.now(), held: call.held };
      hold.setPointerCapture(pointer); // Letting go counts anywhere.
      call.hold(true);
    };
    // A second finger changes nothing.
    hold.onpointerup =
      hold.onpointercancel =
      hold.onlostpointercapture =
        (event) => {
          if (event.pointerId !== pointer) return;
          pointer = undefined;
          call.hold(false);
        };
    // A screen reader can't hold: one press begins, the next one ends.
    hold.onclick = (event) => {
      if (event.detail !== 0) return;
      // Some of them send a short press of a pointer first, which has changed `held`.
      call.hold(!(Date.now() - press.at < PRESS_MS ? press.held : call.held));
      press.at = -Infinity;
    };
    // On a phone the keyboard would close, and the buttons would move, if the text field lost the focus.
    hold.onmousedown = (event) => {
      if (small().matches && document.activeElement instanceof HTMLTextAreaElement)
        event.preventDefault();
    };
    hold.oncontextmenu = (event) => event.preventDefault();
    let keyHolds = false;
    // A button that was only clicked, or got the focus by itself, isn't meant by the space bar.
    let byKeys = false;
    document.addEventListener("pointerdown", () => (byKeys = false), { capture: true });
    const isHold = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return false;
      if (event.target === hold) return event.code === "Space" || event.code === "Enter";
      // A space at the beginning of a message means nothing, so there it is for talking as well.
      if (event.target instanceof HTMLTextAreaElement && !event.target.value)
        return (
          event.code === "Space" &&
          !event.shiftKey &&
          !event.isComposing &&
          !event.target.closest("dialog") // There the page can't be seen saying that it listens.
        );
      const elsewhere = (event.target as Element).closest?.(
        byKeys ? "input,textarea,button,a,summary" : "input:not([type=checkbox]),textarea",
      );
      return event.code === "Space" && !elsewhere;
    };
    document.addEventListener("keydown", (event) => {
      if (event.key === "Tab" || event.key.startsWith("Arrow")) byKeys = true;
      // With Command held, macOS may never say that the space bar was let go.
      if (keyHolds && (event.metaKey || event.ctrlKey || event.altKey)) {
        keyHolds = false;
        return call.hold(false);
      }
      // Held, it must not write spaces either where the focus or a text has come meanwhile.
      if (keyHolds && event.repeat && event.code === "Space") return event.preventDefault();
      if (!call.inCall || !call.push || !isHold(event)) return;
      event.preventDefault();
      if (event.repeat) return; // After letting go by itself it has to be pressed again.
      keyHolds = true;
      call.hold(true);
    });
    document.addEventListener("keyup", (event) => {
      if (event.code !== "Space" && event.code !== "Enter") return;
      if (event.target === hold) event.preventDefault(); // It would be a click as well.
      if (keyHolds) call.hold(false);
      keyHolds = false;
    });
    const letGo = () => {
      keyHolds = false;
      pointer = undefined; // It may never be reported as gone.
      call.letGo();
    };
    addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", () => document.hidden && letGo());
  }
}
