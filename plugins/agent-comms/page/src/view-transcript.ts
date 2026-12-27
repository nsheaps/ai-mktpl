// The transcript. The user is on the right, the
// others on the left, and the time stands across from the text.

import type { Call } from "./call.ts";
import type { Colors } from "./colors.ts";
import { get, GLIDE_MS, lookUp, make } from "./dom.ts";
import type { Entry } from "./frames.ts";
import { Glide } from "./glide.ts";
import { icon } from "./message-box.ts";
import { markdown, plain, type Heard } from "./markdown.ts";
import { drawTaskLinks, openByPress } from "./task-links.ts";

const NOTE: Record<string, string> = {
  waiting: "not said yet",
  playing: "speaking",
  cut: "interrupted",
  withdrawn: "not heard",
  failed: "not spoken",
};
/** Only for a screen reader: a line that comes and goes would move the chat, and 🛑 says enough. */
const ONLY_SAID = ["playing", "cut"];

/** Of these something was said aloud. Without a state it was heard to its end. */
const SAID = [undefined, "heard", "playing", "cut"];
const LOUDSPEAKER = "M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dated = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const exact = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });

/** The click that belongs to a tap comes within this time. */
const TAP_MS = 1_000;

/** So long after a finger or wheel has moved it up, a new size doesn't take the chat to its end. */
const UP_MS = 300;

type Reading = { id: string; top: number; height: number };
type Place = { older: boolean; mine: boolean; first: boolean };

export class TranscriptView {
  private box = get("transcript");
  private entries = get("entries");
  private live = get("live");
  private speaker = ""; // Who said the last message, if it is from today
  private shown = new Map<string, { key: string; element: HTMLElement }>();
  private follows = true;
  /** Leads to the newest message, while that is out of sight. */
  private latest = get<HTMLButtonElement>("latest");
  /** The first message in sight and its place in the box, while the user has scrolled up. */
  private reading?: Reading;
  private newest?: string;
  /** The heights at the last look, to tell the user's scrolling from the browser's. */
  private heights = "";
  private movedUp = -Infinity;
  /** The user's choice: the words said are always there, or only after a press. */
  private always = true;
  /** The replies whose words the user has opened. */
  private opened = new Set<string>();
  private glide = new Glide(this.box, (byUser) => {
    this.follows = !byUser;
    if (byUser) this.look();
    else this.keepPlace();
  });

  constructor(
    private call: Call,
    private colors: Colors,
    openTask: (id: string, link: () => HTMLElement | undefined) => void,
  ) {
    openByPress(this.entries, openTask);
    let scrolledAt = -Infinity;
    this.box.addEventListener("scroll", () => {
      scrolledAt = performance.now();
      this.look();
    });
    const resized = () => {
      if (this.goesUp()) return;
      // Not while the user reads further up: the place from before the change is needed then.
      if (this.follows) this.look();
      this.keepPlace(true);
    };
    addEventListener("resize", resized);
    new ResizeObserver(resized).observe(this.box);
    this.watchForUp();
    // A tap that only stops the gliding chat is no press.
    let stoppedAt = -Infinity;
    this.latest.onpointerdown = ({ pointerType }) => {
      const now = performance.now();
      stoppedAt = pointerType === "touch" && now - scrolledAt < GLIDE_MS ? now : -Infinity;
    };
    this.latest.onmousedown = (event) => event.preventDefault(); // The text field keeps the focus.
    this.latest.onclick = (event) => {
      // A key gives no detail.
      if (event.detail && performance.now() - stoppedAt < TAP_MS) return;
      this.glide.stop();
      this.follows = true;
      this.keepPlace();
    };
    this.entries.addEventListener("keydown", (event) => this.moveTime(event));
    this.entries.addEventListener("click", ({ target }) => {
      const button = (target as Element).closest<HTMLElement>(".words-said");
      if (button) this.toggleWords(button);
    });
    this.entries.addEventListener("copy", (event) => copy(event, this.entries));
  }

  /** The user has sent something themselves, so they want to see the end. */
  toEnd(): void {
    this.follows = true;
    this.glide.start();
    this.showLatest();
  }

  showWords(always: boolean): void {
    this.always = always;
    this.opened.clear();
    this.draw();
  }

  private toggleWords(button: HTMLElement): void {
    const message = button.closest<HTMLElement>("[data-id]")!;
    const { id } = message.dataset;
    const open = !this.opened.delete(id!);
    if (open) this.opened.add(id!);
    this.look();
    button.setAttribute("aria-expanded", String(open));
    message.querySelector<HTMLElement>(".spoken")!.hidden = !open;
    this.keepPlace();
  }

  /** Where is the user? At every "scroll", and before something is drawn: that can come first. */
  private look(): void {
    if (!this.box.clientHeight || this.glide.running) return; // Not shown at the moment.
    const atTheEnd = this.atTheEnd();
    // With another size the browser scrolls by itself, and this can come before "resize". That
    // isn't the user scrolling up, so it goes back to the end.
    const resized = this.measure() !== this.heights;
    if (!atTheEnd && this.follows && resized && !this.goesUp()) return this.keepPlace();
    this.follows = atTheEnd;
    this.heights = this.measure();
    this.reading = this.follows ? undefined : this.firstVisible();
    this.showLatest();
  }

  private atTheEnd(): boolean {
    return this.box.scrollHeight - this.box.scrollTop - this.box.clientHeight < 40;
  }

  /** Scrolls down by itself. If the user has scrolled up, what they read stays where it is, also
      when older entries come in above or the lines get another width. `resized`: a message that
      begins above the edge has another height now, and the same part of it stays at the edge. */
  private keepPlace(resized = false): void {
    if (!this.box.clientHeight || this.glide.running) return; // Not shown at the moment.
    const element = this.reading && this.shown.get(this.reading.id)?.element;
    if (this.follows) this.box.scrollTop = this.box.scrollHeight;
    else if (element) {
      const { top, height } = element.getBoundingClientRect();
      const before = this.reading!;
      const share = resized && before.top < 0 && before.height ? height / before.height : 1;
      const moved = top - this.box.getBoundingClientRect().top - before.top * share;
      // Without need it isn't touched: that can end a gliding.
      if (Math.abs(moved) >= 1) this.box.scrollTop += moved;
    }
    if (this.atTheEnd()) this.follows = true; // Everything fits now, for example.
    if (this.follows) this.heights = this.measure();
    this.showLatest();
  }

  private showLatest(): void {
    // Hidden with the focus on it, the next key would go nowhere.
    if (this.follows && document.activeElement === this.latest)
      this.box.focus({ preventScroll: true });
    this.latest.hidden = this.follows;
    if (this.follows) this.markNew(false);
  }

  private markNew(is: boolean): void {
    this.latest.classList.toggle("new", is);
    if (is) this.latest.setAttribute("aria-description", "Something new is there");
    else this.latest.removeAttribute("aria-description");
  }

  /** A phone's address bar can change the height while the user scrolls. The user wins. */
  private watchForUp(): void {
    const up = () => (this.movedUp = performance.now());
    const passive = { passive: true };
    let finger = 0;
    const touch = (event: TouchEvent) => {
      const { clientY } = event.touches[0]!;
      if (event.type === "touchmove" && clientY > finger) up();
      finger = clientY;
    };
    // With Ctrl the wheel zooms.
    this.box.addEventListener(
      "wheel",
      ({ deltaY, ctrlKey }) => deltaY < 0 && !ctrlKey && up(),
      passive,
    );
    this.box.addEventListener("touchstart", touch, passive);
    this.box.addEventListener("touchmove", touch, passive);
  }

  private goesUp(): boolean {
    return performance.now() - this.movedUp < UP_MS;
  }

  private measure(): string {
    return `${this.box.scrollHeight} ${this.box.clientHeight}`;
  }

  draw(): void {
    this.look();
    this.entries.classList.toggle("by-press", !this.always); // Then replies have a loudspeaker.
    const wanted: HTMLElement[] = [];
    const seen = new Set<string>();
    const now = day.format(Date.now());
    let lastDay = "";
    let speaker = "";
    let refocus: HTMLElement | undefined;
    const show = (id: string, key: string, build: () => HTMLElement) => {
      let one = this.shown.get(id);
      if (one?.key !== key) {
        const focus = one?.element.contains(document.activeElement) && document.activeElement;
        this.shown.set(id, (one = { key, element: build() }));
        // It isn't in the page yet.
        const next = focus && one.element.querySelector<HTMLElement>("." + focus.classList[0]);
        if (next) refocus = next;
      }
      seen.add(id);
      wanted.push(one.element);
    };
    for (const entry of this.call.transcript.shown()) {
      const today = day.format(entry.at);
      if (today !== lastDay) {
        show("day " + today, today, () => make("h2", { class: "day", text: today }));
        lastDay = today;
        speaker = "";
      }
      const mine = this.call.isMine(entry);
      const name = `${mine} ${entry.who.name}`;
      const place = { older: today !== now, mine, first: name !== speaker };
      speaker = name;
      const key = JSON.stringify([place, entry, this.always]);
      show(entry.id, key, () => this.entry(entry, place));
    }
    const last = lastDay === now ? speaker : "";
    if (last !== this.speaker) {
      this.speaker = last;
      this.drawLive(); // Words coming in may need a name now, or none any more.
    }
    for (const [id, { element }] of this.shown) {
      if (seen.has(id)) continue;
      element.remove();
      this.shown.delete(id);
    }
    let place = this.entries.firstElementChild;
    for (const element of wanted) {
      if (element === place) place = place.nextElementSibling;
      else this.entries.insertBefore(element, place);
    }
    while (place) {
      const next: Element | null = place.nextElementSibling;
      place.remove();
      place = next;
    }
    refocus?.focus({ preventScroll: true });
    this.oneTabStop();
    this.drawTaskLinks();
    // New is what others have said since, not the user's own message.
    const all = this.call.transcript.shown();
    const later = all.slice(all.findIndex(({ id }) => id === this.newest) + 1);
    if (!this.follows && later.some((entry) => !this.call.isMine(entry))) this.markNew(true);
    this.newest = all.at(-1)?.id;
    this.keepPlace();
  }

  /** The list of tasks may have changed, or the call has ended. */
  drawTaskLinks(): void {
    for (const entry of this.call.transcript.sorted()) {
      const message = this.shown.get(entry.id)?.element;
      if (message) drawTaskLinks(this.call, entry, message);
    }
  }

  private firstVisible(): Reading | undefined {
    const edge = this.box.getBoundingClientRect().top;
    for (const element of this.entries.querySelectorAll<HTMLElement>("[data-id]")) {
      const { top, bottom, height } = element.getBoundingClientRect();
      // One that only just touches the edge isn't read any more.
      if (bottom > edge + 1) return { id: element.dataset.id!, top: top - edge, height };
    }
    return undefined;
  }

  private entry(entry: Entry, { older, mine, first }: Place): HTMLElement {
    const when = make("button", { type: "button", class: "when" });
    const moment = make("time", { text: (older ? dated : time).format(entry.at) });
    moment.dateTime = new Date(entry.at).toISOString();
    when.append(moment);
    when.dataset.exact = exact.format(entry.at);
    when.setAttribute("aria-label", when.dataset.exact);
    when.tabIndex = -1;
    when.onclick = () => when.focus(); // Safari doesn't do that by itself.
    if (entry.typed) when.append(sign("⌨️", "typed", "typed"));

    const body = make("div", { class: "text" });
    const spoken = entry.kind === "reply" && typeof entry.spoken === "string";
    const own = spoken && entry.spoken !== "";
    const said = entry.kind === "reply" && entry.spoken !== "" && SAID.includes(entry.state);
    // The place where the user cut in is never hidden (its line has it, if there is one).
    const inLine = own && (this.always || entry.state === "cut");
    // With chat only, for example, it wasn't said aloud, or perhaps not all of it.
    const silent = Array.isArray(entry.doubt) && entry.doubt.includes("stopped");
    const byPress = said && !inLine && !this.always && (own || !silent);
    const marked = spoken && (inLine || said || !own);
    if (entry.unclear) {
      body.classList.add("unclear");
      body.textContent = "Something was said that I couldn't understand";
    } else if (entry.kind === "words" && !entry.typed) body.textContent = entry.text;
    else {
      body.classList.add("markdown");
      // With a sentence of its own for the voice, the marks belong there and the text stays whole.
      body.append(markdown(entry.text, marked ? undefined : heardPart(entry)));
    }
    // A reply has its time once it's spoken.
    const timed = entry.kind === "reply" && entry.state === "waiting" ? undefined : when;
    const name = entry.who.name || (entry.kind === "reply" ? "Claude" : "");
    const element = this.message(entry.kind, name, { mine, first }, body, timed);
    element.dataset.id = entry.id;
    let voiced = body;
    if (inLine || byPress) {
      const line = make("p", { class: "spoken" }, sign("🔊", "said", "said"));
      if (own) line.append(plain(entry.spoken!, heardPart(entry)));
      else inOneLine(markdown(entry.text, heardPart(entry)), line);
      body.after(line);
      if (inLine) voiced = line;
      else {
        const open = this.opened.has(entry.id);
        line.hidden = !open;
        line.id = "said-" + entry.id;
        element.append(wordsButton(line.id, open, silent ? "Words for the voice" : "Words said"));
      }
    }
    const note = entry.kind === "reply" ? lookUp(NOTE, entry.state) : undefined;
    if (note) {
      element.dataset.state = entry.state;
      if (ONLY_SAID.includes(entry.state!)) {
        element.append(make("span", { class: "only-said", text: note }));
      } else addNote(voiced, note, entry.state === "withdrawn");
    }
    return element;
  }

  /** Name, text and time in their places. The name stands only above the first of a row. */
  private message(
    kind: string,
    name: string,
    { mine, first }: { mine: boolean; first: boolean },
    body: HTMLElement,
    when?: HTMLElement,
  ): HTMLElement {
    const element = make("article", { class: `entry ${kind}` });
    element.classList.toggle("mine", mine);
    element.classList.toggle("first", first);
    element.style.setProperty("--hue", String(this.colors.hue(name, mine)));
    const who = make("span", { class: "who", text: name });
    if (!first) who.classList.add("only-said"); // For a screen reader each message has its name.
    element.append(who, body);
    if (when) element.append(when);
    return element;
  }

  drawLive(): void {
    this.look();
    const people = this.call.state?.people ?? [];
    const name = (id: string) => people.find((person) => person.id === id)?.name ?? "";
    let speaker = this.speaker;
    this.live.replaceChildren(
      ...this.call.typedOpen.map((text) => {
        const body = make("div", { class: "text markdown" }, markdown(text));
        const place = { mine: true, first: true };
        addNote(body, "not sent yet");
        return this.message("unsent", name(this.call.me), place, body);
      }),
      ...[...this.call.live].map(([id, text]) => {
        const body = make("div", { class: "text", text });
        const mine = id === this.call.me;
        const first = `${mine} ${name(id)}` !== speaker; // As it will be when it is final.
        speaker = `${mine} ${name(id)}`;
        return this.message("live", name(id), { mine, first }, body);
      }),
    );
    if (this.follows) this.keepPlace(); // Else it is below what the user reads.
  }

  /** The times are one stop for the Tab key; the arrows go from one to the next. */
  private oneTabStop(): void {
    const all = this.entries.querySelectorAll<HTMLElement>(".when");
    const now = document.activeElement;
    if (now?.matches(".when, .words-said") && this.entries.contains(now))
      return void ((now as HTMLElement).tabIndex = 0);
    for (const one of this.entries.querySelectorAll<HTMLElement>(
      ':is(.when, .words-said)[tabindex="0"]',
    )) {
      one.tabIndex = -1;
    }
    const last = all[all.length - 1];
    if (last) last.tabIndex = 0;
  }

  private moveTime(event: KeyboardEvent): void {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const now = event.target as HTMLElement;
    const message = now.closest(".entry");
    if (!message || !now.matches(".when, .words-said")) return;
    // Right and left: between the time and the words said of one message.
    const beside = { ArrowRight: ".words-said", ArrowLeft: ".when" }[event.key];
    if (!step && !beside) return;
    event.preventDefault();
    const all = [...this.entries.querySelectorAll<HTMLElement>(".when")];
    const next = step
      ? all[all.indexOf(message.querySelector<HTMLElement>(".when")!) + step]
      : message.querySelector<HTMLElement>(beside!);
    if (!next) return;
    now.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }
}

/** Two or more messages are copied with time and name. */
function copy(event: ClipboardEvent, entries: HTMLElement): void {
  const selection = getSelection();
  if (!selection?.rangeCount || !event.clipboardData) return;
  const range = selection.getRangeAt(0);
  const parts: string[] = [];
  for (const entry of entries.querySelectorAll<HTMLElement>(".entry")) {
    const body = entry.querySelector<HTMLElement>(".text")!;
    if (!range.intersectsNode(body)) continue;
    const text = selection.containsNode(body, false) ? body.innerText : part(range, body);
    if (!text.trim()) continue;
    const [moment, who] = ["time", ".who"].map((one) => entry.querySelector(one)!.textContent);
    parts.push(`${moment} ${who}\n${text.trim()}\n`);
  }
  if (parts.length < 2) return;
  event.clipboardData.setData("text/plain", parts.join("\n"));
  event.preventDefault();
}

/** The selected part of one message. */
function part(range: Range, body: HTMLElement): string {
  const inside = document.createRange();
  inside.selectNodeContents(body);
  if (range.compareBoundaryPoints(Range.START_TO_START, inside) > 0) {
    inside.setStart(range.startContainer, range.startOffset);
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, inside) < 0) {
    inside.setEnd(range.endContainer, range.endOffset);
  }
  return inside.toString();
}

/** How much of a reply was heard, if not all of it. */
function heardPart(entry: Entry): Heard | undefined {
  if (entry.kind !== "reply") return undefined;
  if (entry.state === "withdrawn") return { upTo: 0 };
  if (entry.state !== "cut") return undefined;
  return { upTo: entry.heard ?? 0, stop: () => sign("🛑", "stopped here", "stop") };
}

/** In brackets in the line of the text: "(not heard)" in front of it, all others behind. */
function addNote(body: HTMLElement, text: string, before = false): void {
  const note = make("span", { class: "note", text: `(${text})` });
  const edge = before ? body.firstElementChild : body.lastElementChild;
  const line = edge?.matches("p") ? edge : body; // Not into a list, a table or code
  if (before) line.prepend(note, " ");
  else line.append(" ", note);
}

/** The same words as in the text, in one line. Tables and code are never read aloud. */
function inOneLine(from: Node, line: HTMLElement): void {
  for (const one of [...from.childNodes]) {
    if (one instanceof Text || (one as Element).matches(".stop, .unheard")) line.append(one);
    else if ((one as Element).matches("pre, .table, table"))
      line.append((one as Element).matches("pre") ? "[code] " : "[table] ");
    else {
      inOneLine(one, line);
      if (!(one as Element).matches("a, code, del, em, s, span, strong")) line.append(" ");
    }
  }
}

function wordsButton(controls: string, open: boolean, name: string): HTMLElement {
  const button = make("button", { type: "button", class: "words-said" }, icon(LOUDSPEAKER));
  button.setAttribute("aria-label", name);
  button.setAttribute("aria-controls", controls);
  button.setAttribute("aria-expanded", String(open));
  button.title = name;
  button.tabIndex = -1;
  return button;
}

function sign(text: string, meaning: string, kind: string): HTMLElement {
  const element = make("span", { class: kind, text });
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", meaning);
  element.title = meaning;
  return element;
}
