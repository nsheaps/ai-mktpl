// The view for going through something together, as it was tried on a TV: a list with the current item,
// the text beside it, pictures over the whole screen, a list to come back to, and a countdown.
// Everything from outside is put in as text. It knows neither the connection nor where it is shown: it
// builds all of its parts below the place it gets, finds them by class, and takes its sizes from there.
import { markdown } from "../agent-comms/page/src/markdown.ts";
import type { Tab } from "./pages.ts";
import { type Entry, type More, type Review, type Row, type Step, toReview } from "./review.ts";
import { isNumber } from "./opened.ts";
import { ending } from "./running.ts";
import { firstThatFits, type Line, without } from "./shorten.ts";

type Child = Node | string;

function el(name: string, kind = "", ...children: Child[]): HTMLElement {
  const made = document.createElement(name);
  if (kind) made.className = kind;
  made.append(...children);
  return made;
}

/** Words between backticks look like code. */
function withCode(text: string): HTMLElement {
  const parts = text.split("`");
  if (parts.length < 3) return el("span", "", text);
  return el("span", "", ...parts.map((part, i) => (i % 2 ? el("code", "", part) : part)));
}

/** Several people may look at the page, so a link opens beside it and says nothing of where it
 *  was pressed. In a diff, each line has the colour of what happens to it. */
function written(text: string): HTMLElement {
  const place = el("div", "markdown");
  place.append(markdown(text));
  for (const link of place.querySelectorAll("a")) {
    const target = link.textContent ?? "";
    if (!/^https?:\/\//i.test(link.getAttribute("href") ?? "")) link.replaceWith(target);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  for (const code of place.querySelectorAll<HTMLElement>("code[data-language=diff]")) {
    const lines = (code.textContent ?? "").replace(/\n$/, "").split("\n");
    const kind = (line: string) =>
      /^(\+\+\+|---) /.test(line)
        ? "file"
        : { "+": "added", "-": "removed", "@": "where" }[line[0]!];
    code.replaceChildren(...lines.map((line) => el("span", kind(line), line)));
  }
  return place;
}

/** What can be said aloud stands in “quotes” and becomes a pill. */
function withPills(place: HTMLElement, text: string): void {
  if (place.dataset.text === text) return;
  place.dataset.text = text;
  const parts = text.split(/\u201c([^\u201d]*)\u201d/);
  place.replaceChildren(
    ...parts.flatMap((part, i) => (part ? [el("span", i % 2 ? "say" : "", part)] : [])),
  );
}

/** Not “you” and “me”: on a screen it isn't clear who is speaking. */
const SIGNS = { you: "👤", agent: "🤖" } as const;
const nameOf = (step: Step) => `${step.who}\n${step.text}`;
const icon = (mark: string) => (mark === "spin" ? el("i", "spin") : el("span", "icon", mark));

/** Drawn, because not every screen has the emoji. */
function mark(kind: Row["mark"]): HTMLElement {
  const made = el("i", `mark ${kind}`, kind === "question" ? "?" : kind === "left" ? "←" : "");
  if (kind !== "done") return made;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M5 13l5 5L19 7");
  svg.append(path);
  made.append(svg);
  return made;
}

/** The whole page, so that what stands beside the view is seen as well. Undefined where the browser
 *  can't do it, such as on an iPhone. */
function fullButton(): HTMLElement | undefined {
  if (!document.fullscreenEnabled) return undefined;
  const button = el("button", "full") as HTMLButtonElement;
  button.type = "button";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.append(path);
  button.append(svg);
  const draw = () => {
    const on = document.fullscreenElement !== null;
    button.title = on ? "Leave full screen (Esc)" : "Full screen";
    button.setAttribute("aria-label", on ? "Leave full screen" : "Full screen");
    path.setAttribute(
      "d",
      on ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
    );
  };
  draw();
  // Escape leaves it as well.
  document.addEventListener("fullscreenchange", draw, { signal: ending.signal });
  button.onclick = () =>
    void (
      document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen()
    ).catch(() => {}); // The browser said no: then nothing changes.
  return button;
}

/** How long ago, in one short form: "now", "49m", "2h13m", "1d23h46m". What is zero is left out. */
export function ago(since: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return "now"; // Another device's clock may be ahead.
  const parts = {
    d: Math.floor(minutes / 1440),
    h: Math.floor(minutes / 60) % 24,
    m: minutes % 60,
  };
  return Object.entries(parts)
    .map(([unit, count]) => (count > 0 ? `${count}${unit}` : ""))
    .join("");
}

/** What is in progress and hasn't moved for a while stands out: over 10, 15 and 20 minutes. */
export function lateness(since: string, now = Date.now()): "" | "yellow" | "orange" | "red" {
  const minutes = (now - Date.parse(since)) / 60_000;
  if (minutes > 20) return "red";
  if (minutes > 15) return "orange";
  return minutes > 10 ? "yellow" : "";
}

/** How long ago it is now, and in the list of what is in progress also its colour. Returns whether it may
 *  need another width now. */
function setAgo(one: HTMLTimeElement): boolean {
  const [text, before] = [ago(one.dateTime), one.textContent];
  if (before !== text) one.textContent = text;
  const late = one.dataset.late === undefined ? undefined : lateness(one.dateTime);
  const turned = late !== one.dataset.late;
  if (turned) one.dataset.late = late;
  return turned || before.length !== text.length;
}

/** The clock keeps it right. */
function agoOf(since: string, busy: boolean): HTMLElement[] {
  if (!since) return [];
  const made = el("time", "ago") as HTMLTimeElement;
  made.dateTime = since;
  if (busy) made.dataset.late = "";
  setAgo(made);
  return [made];
}

/** The text of one line, as a link if it leads somewhere, and how it is. */
function saidOf(text: string, href = "", note = ""): HTMLElement[] {
  const said = el(href ? "a" : "span", "said", text);
  if (said instanceof HTMLAnchorElement)
    Object.assign(said, { href, target: "_blank", rel: "noopener noreferrer" });
  return [said, ...(note ? [el("span", "note", note)] : [])];
}

/** What stands below an entry: always a list, also for a single line, so that all of them look alike. */
function below(entry: Entry, gone = 0): HTMLElement[] {
  const { details, detailsSince, detailsGo, detailsMore, icon } = entry;
  const all = details.map((text, i) => ({
    ...detailsMore[i],
    ...{ text, since: detailsSince[i] ?? "", goes: detailsGo[i] ?? 0 },
  }));
  const lines = without(all, gone).map((one: Line & Partial<More>) => {
    const line = el("li", "", ...saidOf(one.text, one.href, one.note));
    line.append(...agoOf(one.since, icon === "spin"));
    if (one.level) {
      line.classList.add("on");
      line.style.setProperty("--level", String(one.level));
    }
    return line;
  });
  return lines.length > 0 ? [el("ul", "under", ...lines)] : [];
}

/** One line of "progress". Each circle is a third of a second behind the one above it. */
function progressLine(one: Entry, before: number): HTMLElement {
  if (one.href) {
    const root = el("div", "root", ...saidOf(one.text, one.href, one.note));
    root.append(...agoOf(one.since, false));
    return el("div", "line tree", root, ...below(one));
  }
  const sign = icon(one.icon);
  // Begun long ago, so that all of them turn from the start.
  if (one.icon === "spin") sign.style.animationDelay = `${before * 0.35 - 60}s`;
  const line = el("div", "line", el("span", "sign", sign), el("b", "", one.id || one.n));
  if (isNumber(one.id)) {
    line.dataset.number = one.id;
    line.tabIndex = 0;
    line.setAttribute("role", "button");
  }
  const name = withCode([one.strong, one.text].filter(Boolean).join(" "));
  line.append(el("span", "name", name, ...agoOf(one.since, one.icon === "spin")), ...below(one));
  return line;
}

/** What a picture's name stands for: a `data:` address, or nothing if it isn't there. Other addresses
 *  count as nothing, too, because the page around the view may allow them. */
export type Pictures = (file: string) => string | undefined;

const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,/;

/** Sets the largest size in which nothing is cut off, or else the smallest one. With `quick` only the
 *  smallest one is tried: that's enough to know whether it fits at all. */
function shrinkToFit(
  texts: HTMLElement[],
  places: HTMLElement[],
  start: number,
  least: number,
  quick = false,
): { size: number; cut: boolean } {
  const set = (size: number) => {
    for (const one of texts) one.style.setProperty("--size", size.toFixed(3));
    return places.some(
      (one) =>
        one.scrollHeight > one.clientHeight + 1 ||
        // What is too much for two columns makes a third one.
        (one.matches(".flow") && one.scrollWidth > one.clientWidth + 1),
    );
  };
  if (texts.length === 0 || (!set(start) && !quick)) return { size: start, cut: false };
  const pixels = Math.min(...texts.map((one) => parseFloat(getComputedStyle(one).fontSize)));
  const smallest = Math.min(start, (start * least) / pixels);
  for (let size = start - 0.05; size > smallest && !quick; size -= 0.05)
    if (!set(size)) return { size, cut: false };
  return { size: smallest, cut: set(smallest) };
}

class View {
  /** Some of it can only be seen by scrolling. */
  tooLong = false;
  private fitted = { key: "", cut: false };
  /** The entries of a compact list with their places, and how far their lines are taken away now. */
  private busy: { entry: Entry; line: HTMLElement }[] = [];
  private gone = 0;
  picture: Pictures = () => undefined;
  private drawn: (string | undefined)[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly title = el("span");
  private readonly sub = el("small");
  private readonly columns = el("div", "columns");
  private readonly pictures = el("div", "pictures");
  /** Only the lines scroll. The title and what can be said stay in view. */
  private readonly rows = el("div", "rows");
  private readonly box = el("div", "box");
  private readonly menu = el("div", "menu", this.box);
  private readonly left = el("div", "pill left", el("b", "", "Back to"), el("span"));
  private readonly next = el("div", "pill next", el("b", "", "Up next"), el("span"));
  private readonly pills = el("div", "pills", this.left, this.next);
  private readonly who = el("div", "who", el("i"), el("b"), el("span"));
  private readonly helpers = el("div", "helpers");
  /** Unseen: gives the balls the width of the name with "idle", whatever the state is. */
  private readonly measure = el("div", "measure");
  /** What else there is to see. The place that shows the view says what, and hears of a click. */
  private readonly tabs = el("div", "tabs");
  private readonly balls = new Map<string, HTMLElement>();
  private readonly wheel = el("div", "wheel");
  readonly stage = el(
    "div",
    "stage",
    el(
      "div",
      "body",
      el("div", "page", el("h1", "", this.title, this.sub), this.columns),
      this.pictures,
      this.menu,
    ),
    el(
      "div",
      "foot",
      el("div", "me", this.who, el("div", "below", this.measure, this.helpers)),
      this.pills,
      this.tabs,
    ),
  );
  private last = "";
  private shown: Review | undefined;
  private seen = new Set<string>();
  private open = "";
  /** The steps that were seen as done, so that only a new one is crossed out before your eyes. */
  private crossed = new Set<string>();
  private nextStep = "";
  private follow = () => {};
  private framed: HTMLElement | undefined;
  private glidesUntil = 0;
  private readonly sizes = new ResizeObserver(() => {
    this.follow();
    if (this.isCut()) this.reveal(); // A line above it has folded up.
  });
  private readonly places = new ResizeObserver(() => this.reveal());

  constructor(root: HTMLElement) {
    const full = fullButton();
    if (full) this.stage.lastElementChild!.append(full);
    root.classList.add("canvas-view");
    root.replaceChildren(this.stage);
    // Also called when the view is taken out of the page and when it's put back.
    new ResizeObserver(() => {
      this.fit();
      this.timer ??= setInterval(() => this.clock(), 1000);
    }).observe(this.stage);
    // Whatever makes the text longer or its place smaller: the next step stays in view.
    const step = new ResizeObserver(() => this.toNextStep(this.shown?.steps ?? [], true));
    const title = this.title.parentElement!; // The clock may give it a second line.
    for (const one of [title, this.columns, title.parentElement!]) step.observe(one);
  }

  private clock(): void {
    // Whoever empties the place needn't say so.
    if (!this.stage.isConnected) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    const now = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    this.sub.textContent = [now, this.shown?.sub].filter(Boolean).join(" · ");
    const wider = [...this.columns.querySelectorAll("time")].map(setAgo);
    if (wider.includes(true)) this.fit();
  }

  show(review: Review): void {
    const { state, who, helpers, ...rest } = review;
    this.who.className = `who ${who ? state : "none"}`;
    this.who.children[1]!.textContent = who;
    this.who.children[2]!.textContent = state;
    this.measure.dataset.who = who;
    this.showHelpers(who ? helpers : []);
    this.showPictures(review.pictures); // Before the rest: one may have come since.
    const all = JSON.stringify(rest);
    if (all === this.last) return;
    this.last = all;
    this.title.textContent = review.title;
    this.showMenu(review);
    this.pill(this.left, review.left);
    this.pill(this.next, review.next);
    this.showColumns(review);
    this.shown = review;
  }

  /** A ball stays the same one while its helper is there, so that only what changes moves. */
  private showHelpers(helpers: Review["helpers"]): void {
    const here = new Set(helpers.map((one) => one.id));
    for (const [id, ball] of this.balls) {
      if (here.has(id)) continue;
      this.balls.delete(id);
      ball.classList.add("gone");
      setTimeout(() => ball.remove(), 400); // Until it has shrunk.
    }
    for (const { id, state } of helpers) {
      let ball = this.balls.get(id);
      if (!ball) {
        this.balls.set(id, (ball = el("i")));
        this.helpers.append(ball);
      }
      ball.className = state;
    }
    const working = helpers.filter((one) => one.state === "working").length;
    this.helpers.setAttribute("role", "img");
    this.helpers.setAttribute("aria-label", `${helpers.length} helpers, ${working} working`);
  }

  offer(tabs: Tab[], choose: (name: string) => void): void {
    const now = JSON.stringify(tabs);
    if (this.tabs.dataset.shown === now) return;
    const focused = this.tabs.contains(document.activeElement);
    this.tabs.dataset.shown = now;
    this.stage.classList.toggle("with-tabs", tabs.length > 0);
    const names = tabs.map(({ name, title, here }) => {
      const button = el("button", here ? "tab here" : "tab", title) as HTMLButtonElement;
      button.type = "button";
      button.title = title;
      if (here) button.setAttribute("aria-current", "page");
      button.onclick = () => choose(name);
      return button;
    });
    const how = el("small", "", "Tap it or say its name to switch");
    this.tabs.replaceChildren(...(tabs.length > 0 ? [el("div", "", ...names), how] : []));
    if (focused) this.tabs.querySelector<HTMLElement>(".here")?.focus({ preventScroll: true });
    this.fit(); // They may have taken a line from what is above them.
  }

  private pill(pill: HTMLElement, text: string): void {
    const place = pill.children[1]!;
    if (place.textContent === text) return;
    place.textContent = text;
    pill.classList.remove("on");
    void pill.offsetWidth; // So that it slides in again.
    pill.classList.toggle("on", text !== "");
  }

  private showPictures(pictures: Review["pictures"]): void {
    const place = this.pictures;
    const text = JSON.stringify(pictures);
    const sources = (pictures?.items ?? []).map(({ file }) => {
      const src = this.picture(file);
      return src && PICTURE.test(src) ? src : undefined;
    });
    const same = sources.every((src, i) => src === this.drawn[i]);
    if (place.dataset.shown === text && same) return;
    place.dataset.shown = text;
    this.drawn = sources;
    place.classList.toggle("on", pictures !== null);
    if (!pictures) return place.replaceChildren();
    const ask = el("p");
    withPills(ask, pictures.ask);
    const items = pictures.items.map(({ text }, i) => {
      const src = sources[i];
      if (!src)
        return el(
          "div",
          "one missing",
          el("em", "", "This picture isn't there"),
          el("span", "", text),
        );
      const img = el("img") as HTMLImageElement;
      img.alt = text;
      img.src = src;
      return el("div", "one", img, el("span", "", text));
    });
    const row = el("div", pictures.crop ? "row crop" : "row", ...items);
    place.replaceChildren(el("h2", "", pictures.title), ask, row);
  }

  private showMenu({ menu, countdown }: Review): void {
    const [place, box] = [this.menu, this.box];
    // Which one is selected isn't part of it: the frame then glides there.
    const text = JSON.stringify(
      menu && { ...menu, rows: menu.rows.map((one) => ({ ...one, selected: 0 })) },
    );
    if (place.dataset.shown !== text) {
      place.dataset.shown = text;
      place.classList.toggle("on", menu !== null);
      box.replaceChildren();
      if (menu) {
        const rows = menu.rows.map((one) => {
          const row = el("div", `item ${one.mark}`, mark(one.mark), el("span", "", one.text));
          if (one.since) row.append(el("small", "", `since ${one.since}`));
          return row;
        });
        this.rows.replaceChildren(el("div", "glide"), ...rows);
        box.append(el("h2", "", menu.title), el("div", "sort", menu.sort));
        box.append(this.rows, el("div", "hint"));
      }
    }
    if (!menu) return;
    const rows = [...box.querySelectorAll<HTMLElement>(".item")];
    const at = menu.rows.findIndex((one) => one.selected);
    rows.forEach((row, i) => {
      row.classList.toggle("selected", i === at);
      // Halfway through the countdown the line that's done folds up. If it's stopped, it comes back.
      const fold = row.classList.contains("done") && countdown !== null && countdown <= 5;
      if (fold && !row.style.height) {
        row.style.height = `${row.offsetHeight}px`;
        void row.offsetWidth;
      }
      if (!fold) row.style.height = "";
      row.classList.toggle("folded", fold);
    });
    this.count(rows[at], countdown);
    const hint = "Say \u201cdon\u2019t move on by yourself\u201d to turn the countdown off";
    withPills(box.querySelector(".hint")!, countdown === null ? menu.hint : hint);
    this.glide(rows[at]);
  }

  private glide(row: HTMLElement | undefined): void {
    const frame = this.box.querySelector<HTMLElement>(".glide")!;
    // It glides only when another line is selected. When sizes change, it sticks to its line.
    const fresh = !this.framed?.isConnected;
    const moves = this.framed?.isConnected && row !== this.framed;
    if (moves) this.glidesUntil = performance.now() + 900;
    this.framed = row;
    frame.classList.toggle("on", row !== undefined);
    this.sizes.disconnect();
    if (!row) return;
    this.follow = () => {
      frame.classList.toggle("glides", performance.now() < this.glidesUntil);
      frame.style.top = `${row.offsetTop}px`;
      frame.style.height = `${row.offsetHeight}px`;
    };
    this.follow();
    if (moves || fresh) this.reveal(row);
    for (const one of row.parentElement!.children) if (one !== frame) this.sizes.observe(one);
    this.places.disconnect();
    this.places.observe(this.menu);
  }

  private isCut(): boolean {
    const [row, { rows }] = [this.framed, this];
    if (!row) return false;
    const top = row.offsetTop - rows.scrollTop;
    return top < 0 || top + row.offsetHeight > rows.clientHeight;
  }

  /** In a low place not all lines have room. */
  private reveal(row = this.framed): void {
    const { rows } = this;
    if (row) rows.scrollTop = row.offsetTop + row.offsetHeight / 2 - rows.clientHeight / 2;
  }

  private count(row: HTMLElement | undefined, countdown: number | null): void {
    for (const old of this.box.querySelectorAll<HTMLElement>(".going"))
      if (old !== row || countdown === null) {
        old.classList.remove("going");
        old.querySelectorAll(".bar, .in").forEach((one) => one.remove());
      }
    if (!row || countdown === null) return;
    if (!row.classList.contains("going")) {
      row.classList.add("going");
      row.append(el("div", "bar"));
      row.append(el("span", "in", el("span"), el("span", "say", "say \u201chang on\u201d")));
      void row.offsetWidth;
    }
    row.querySelector<HTMLElement>(".bar")!.style.width =
      `${Math.min(100, Math.max(0, countdown - 1) * 10)}%`;
    row.querySelector(".in")!.firstChild!.textContent = `Moving on in ${countdown}`;
  }

  private showColumns(review: Review): void {
    const place = this.columns;
    const fresh = this.shown?.title !== review.title;
    if (fresh) {
      this.seen.clear();
      this.crossed = new Set(review.steps.filter((one) => one.state === "done").map(nameOf));
      this.nextStep = "";
    }
    place.className = `columns ${review.kind}${review.steps.length > 0 ? " with-steps" : ""}`;
    let columns = review.columns;
    const [first] = columns;
    if (review.kind === "split" && first) {
      columns = columns.slice(1);
      this.turn(first.entries);
    }
    const scrolled = fresh ? [] : this.lists().map((one) => one.scrollTop);
    let open = "";
    let turning = 0;
    [this.busy, this.gone] = [[], 0];
    const made = columns.map(({ title, entries, text }) => {
      if (review.kind === "progress") {
        const lines = entries.map((one) => progressLine(one, one.icon === "spin" ? turning++ : 0));
        entries.forEach((entry, i) => this.busy.push({ entry, line: lines[i]! }));
        return el("div", "column", ...(title ? [el("h2", "", title)] : []), ...lines);
      }
      const list = el("ul");
      entries.forEach((one, i) => {
        const item = el("li", one.head ? "head" : "", ...this.inside(one));
        const key = [title.split(" (")[0], one.id, one.head, one.strong, one.text].join("\n");
        if (one.open && one.details.length > 0) {
          open = `${review.title}\n${one.n}`;
          item.classList.add("open");
          const details = one.details.map((text) => el("div", "", text));
          item.lastElementChild!.append(
            el("div", open === this.open ? "details" : "details new", ...details),
          );
        }
        if (one.selected) item.classList.add("selected");
        if (one.strong && !one.text && !one.n) item.classList.add("ask");
        if (fresh) item.style.animationDelay = `${Math.min(i, 20) * 0.02}s`;
        else item.classList.add(this.seen.has(key) ? "still" : "new");
        this.seen.add(key);
        list.append(item);
      });
      const column = el("div", "column", ...(title ? [el("h2", "", title)] : []));
      if (entries.length > 0) column.append(list);
      if (text) {
        const body = written(text);
        for (const part of body.children) {
          const key = `${part.tagName}\n${part.textContent}`;
          if (!fresh && !this.seen.has(key)) part.classList.add("new");
          this.seen.add(key);
        }
        column.append(body);
      }
      return column;
    });
    this.open = open;
    if (review.steps.length > 0) {
      if (made.length === 0) made.push(el("div", "column"));
      made.at(-1)!.append(...this.steps(review));
    }
    if (review.kind === "split" && first) {
      // The wheel stays, so that it turns.
      for (const old of [...place.children]) if (old !== this.wheel) old.remove();
      if (!this.wheel.isConnected) place.prepend(this.wheel);
      place.append(...made);
    } else place.replaceChildren(...made);
    this.fit();
    this.lists().forEach((one, i) => (one.scrollTop = scrolled[i] ?? 0));
    this.toNextStep(review.steps);
  }

  /** Whose turn it is, and then every step with its owner's sign. */
  private steps({ steps }: Review): HTMLElement[] {
    const next = steps.find((one) => one.state !== "done");
    const left = (whose: Step["who"]) =>
      steps.filter((one) => one.who === whose && one.state !== "done").length;
    const doing = next?.state === "doing" ? "is on the next step" : "has the next step";
    const turn = next ? `${SIGNS[next.who]} ${doing}` : "All done";
    // Explains the signs as well.
    const count = `${SIGNS.you} a person: ${left("you")} left · ${SIGNS.agent} the agent: ${left("agent")} left`;
    const lines = steps.map((one) => {
      const text = el("div", "text", withCode(one.text));
      if (one.waiting && one.state !== "done")
        text.append(el("small", "", `Waits for it: ${one.waiting}`));
      const box = one.state === "doing" ? el("i", "spin") : el("i", "tick");
      if (one.state === "done") box.replaceChildren(...mark("done").childNodes);
      const line = el(
        "li",
        `step ${one.who} ${one.state} still`,
        el("div", "box-place", box),
        el("span", "owner", SIGNS[one.who]),
        text,
      );
      if (one === next) line.classList.add("next");
      if (one.state === "done" && !this.crossed.has(nameOf(one))) {
        line.classList.add("crossing");
        this.crossed.add(nameOf(one));
      }
      return line;
    });
    return [
      el("div", `turn ${next?.who ?? "none"}`, el("b", "", turn), el("small", "", count)),
      el("ul", "steps", ...lines),
    ];
  }

  /** A new next step is brought into view, and again when the place gets another size. It moves no
   *  further than it must, so that the question above stays as long as there's room. */
  private toNextStep(steps: Step[], again = false): void {
    const next = steps.find((one) => one.state !== "done");
    const name = next ? nameOf(next) : "";
    if (name === this.nextStep && !again) return;
    this.nextStep = name;
    const line = this.columns.querySelector<HTMLElement>(".step.next");
    let place = line?.parentElement;
    // The column, or in an upright place the whole view.
    while (place && place !== this.stage && getComputedStyle(place).overflowY !== "auto")
      place = place.parentElement;
    if (!line || !place) return;
    const [at, around] = [line.getBoundingClientRect(), place.getBoundingClientRect()];
    if (at.bottom > around.bottom) place.scrollTop += at.bottom - around.bottom + 8;
  }

  /** What stands before the text, and the text, so that a second line begins under the first. */
  private inside(one: Entry): HTMLElement[] {
    if (one.head) return [el("span", "", one.head)];
    const text = el(
      "div",
      "text",
      ...(one.strong ? [el("b", "", one.strong), " "] : []),
      withCode(one.text),
      ...one.subs.map((sub) =>
        el(
          "div",
          "sub",
          el("div", "beside", ...(sub.mark ? [icon(sub.mark)] : [])),
          withCode(sub.text),
        ),
      ),
    );
    if (one.n) return [el("span", "number", one.n), text];
    if (!one.icon && !one.id) return [text];
    return [el("span", "before", icon(one.icon), el("b", "", one.id)), text];
  }

  /** The current item stays in the middle; what's done moves up, what's to come waits below. */
  private turn(entries: Entry[]): void {
    const at = Math.max(
      0,
      entries.findIndex((one) => one.selected),
    );
    if (this.wheel.children.length !== entries.length) {
      this.wheel.replaceChildren(
        ...entries.map(() => el("div", "", el("span"), el("b"), el("span"))),
      );
      void this.wheel.offsetWidth;
    }
    entries.forEach((one, i) => {
      const line = this.wheel.children[i] as HTMLElement;
      line.children[0]!.replaceWith(icon(one.icon));
      line.children[1]!.textContent = one.id;
      line.children[2]!.textContent = one.text;
      line.classList.toggle("selected", one.selected);
      line.style.opacity = String(Math.max(0, 1 - Math.abs(i - at) * 0.16));
    });
  }

  /** One below the other with the same space between, however high each is. */
  private place(): void {
    const lines = [...this.wheel.children] as HTMLElement[];
    if (lines.length === 0) return;
    const heights = lines.map((line) => line.offsetHeight);
    const at = Math.max(
      0,
      lines.findIndex((line) => line.classList.contains("selected")),
    );
    const gap = this.wheel.clientHeight * 0.006;
    let top = -heights[at]! / 2;
    for (let i = 0; i < at; i++) top -= heights[i]! + gap;
    lines.forEach((line, i) => {
      line.style.transform = `translateY(${top}px)`;
      top += heights[i]! + gap;
    });
  }

  /** Where the pills stand beside the title, it leaves them their room. */
  private leaveRoom(): void {
    const beside = getComputedStyle(this.pills).position === "absolute";
    this.stage.style.setProperty("--pills", `${beside ? this.pills.offsetWidth : 0}px`);
  }

  /** A long title gets a little smaller to stay in one line. If that's not enough, it takes two. */
  private shrink(): void {
    let texts = [...this.wheel.children].map((line) => line.lastElementChild as HTMLElement);
    for (const text of texts) {
      text.className = "";
      text.style.fontSize = "";
    }
    // Step by step, because letters don't shrink evenly. All are read first, then all are changed.
    for (let size = 0.96; texts.length > 0; size -= 0.04) {
      texts = texts.filter((text) => text.scrollWidth > text.clientWidth);
      for (const text of texts) {
        text.style.fontSize = size > 0.75 ? `${size}em` : "";
        if (size <= 0.75) text.className = "long";
      }
      if (size <= 0.75) break;
    }
  }

  private lists(): HTMLElement[] {
    return [...this.columns.querySelectorAll<HTMLElement>(".column")];
  }

  /** Shows the lines of a compact list without those that go up to `gone`. */
  private take(gone: number): void {
    if (gone === this.gone) return;
    this.gone = gone;
    for (const { entry, line } of this.busy) {
      line.querySelector(".under")?.remove();
      line.append(...below(entry, gone));
    }
  }

  /** The largest size for the lists as they stand now. When one of a compact view is much longer than the
   *  other, they share the whole width, one behind the other. */
  private arrange(
    places: HTMLElement[],
    start: number,
    least: number,
    upright: boolean,
    quick: boolean,
  ) {
    const lists = this.lists();
    if (lists.length > 2 && !upright && this.columns.matches(".progress")) {
      this.columns.classList.add("flow"); // Beside each other they'd be too narrow.
      return shrinkToFit(lists, [this.columns], start, least, quick);
    }
    this.columns.classList.remove("flow");
    const beside = shrinkToFit(lists, places, start, least, quick);
    if (upright || !this.columns.matches(".progress")) return beside;
    if (quick ? !beside.cut : beside.size === start) return beside;
    this.columns.classList.add("flow");
    const both = shrinkToFit(lists, [this.columns], start, least, quick);
    if (both.size > 1.1 * beside.size || (beside.cut && !both.cut)) return both;
    this.columns.classList.remove("flow");
    return shrinkToFit(lists, places, start, least, quick);
  }

  /** All in one size, as large as fits, so that nobody has to scroll. What doesn't fit in the smallest
   *  size that can still be read does scroll, and `tooLong` says so. */
  private fit(): void {
    this.leaveRoom();
    this.stage.classList.remove("tight");
    this.shrink();
    this.place();
    const page = this.columns.parentElement!;
    // Upright, everything stands one below the other, and the whole page would have to scroll.
    const upright = getComputedStyle(page).overflowY !== "visible";
    // The larger the screen, the further away it is looked at.
    const least = upright ? 12 : Math.max(12, this.stage.clientWidth * 0.0094);
    const lists = this.lists();
    const start = this.columns.matches(".split, .one") ? 1.25 : 1;
    const places = upright ? [page] : lists;
    this.columns.classList.remove("two");
    const arrange = (quick = false) => this.arrange(places, start, least, upright, quick);
    this.take(0);
    let { size, cut } = arrange();
    const last = Math.max(0, ...this.busy.flatMap(({ entry }) => entry.detailsGo));
    if (cut && last > 0) {
      const fits = (gone: number) => {
        this.take(gone);
        return !arrange(true).cut;
      };
      this.take(firstThatFits(last, fits));
      ({ size, cut } = arrange());
      if (cut) {
        // Whoever has to scroll anyway can see all of them.
        this.take(0);
        ({ size, cut } = arrange());
      }
    }
    if (cut && upright && this.wheel.isConnected) {
      this.stage.classList.add("tight"); // Fewer lines of the list above.
      this.place();
      ({ cut } = shrinkToFit(lists, places, start, least));
    }
    // A long text beside the list: two columns hold more, and their lines are easier to read.
    if (!upright && size < 0.8 * start && this.columns.querySelector(".split .markdown")) {
      this.columns.classList.add("two");
      const two = shrinkToFit(lists, places, start, least);
      if (two.size > size || cut) ({ size, cut } = two);
      else {
        this.columns.classList.remove("two");
        shrinkToFit(lists, places, start, least);
      }
    }
    if (this.menu.classList.contains("on")) {
      // Not with every second of a countdown, or the lines would change size while one folds up.
      const { clientWidth, clientHeight } = this.stage;
      const key = `${clientWidth}x${clientHeight}\n${this.menu.dataset.shown}`;
      if (key !== this.fitted.key) {
        const [rows, close] = [[this.rows], this.rows.classList];
        close.remove("close");
        let fits = shrinkToFit(rows, rows, 1, least);
        if (fits.size < 0.7) {
          close.add("close");
          fits = shrinkToFit(rows, rows, 1, least);
        }
        this.fitted = { key, cut: fits.cut };
      }
      cut ||= this.fitted.cut;
    }
    // On a phone on its side hardly anything fits, and that's no reason to shorten a text.
    this.tooLong = cut && this.stage.clientHeight > 330;
  }
}

const views = new WeakMap<HTMLElement, View>();

/** Whether some of what `root` shows can only be seen by scrolling. */
export const isTooLong = (root: HTMLElement): boolean => views.get(root)?.tooLong ?? false;

/** Shows the data in `root`, again with each new state or when a
 *  picture has come. For data that doesn't fit it returns why, and
 *  what was there stays. To end it, empty `root`. */
export function showReview(
  root: HTMLElement,
  data: unknown,
  picture: Pictures = () => undefined,
): string | undefined {
  let review: Review;
  try {
    review = toReview(data);
  } catch (error) {
    return error instanceof Error ? error.message : "unknown";
  }
  let view = views.get(root);
  if (!view || !root.contains(view.stage)) views.set(root, (view = new View(root)));
  view.picture = picture;
  view.show(review);
  return undefined;
}

/** Names at the bottom right, for what else can be seen in `root`. After `showReview`. */
export const offerPages = (root: HTMLElement, tabs: Tab[], choose: (name: string) => void): void =>
  views.get(root)?.offer(tabs, choose);
