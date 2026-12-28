// The debug view: how the call is, once a second while it can be seen.

import type { Call } from "./call.ts";
import { DebugChanges } from "./debug-changes.ts";
import { copyText, debugSections, type Fact, type Measured, type Section } from "./debug-facts.ts";
import { Measure } from "./debug-measure.ts";
import { copy, get, make, setText } from "./dom.ts";
import type { Link } from "./frames.ts";
import type { Try } from "./sound-try.ts";

const EVERY_MS = 1_000;

export class DebugView {
  private list = get("facts");
  private changes: DebugChanges;
  private measure = new Measure();
  private measured?: Measured;
  private newest?: string;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private call: Call,
    private link: Link,
  ) {
    this.changes = new DebugChanges(call);
    // The browser stops the page and lets it go on. The first can only be told after the second.
    for (const what of ["freeze", "resume"] as const)
      document.addEventListener(what, () => this.changes.notes.add(what));
    // A page that is left is hidden as well, but nobody has put it out of sight.
    let leaving = false;
    addEventListener("pagehide", () => (leaving = true));
    addEventListener("pageshow", () => (leaving = false));
    document.addEventListener("visibilitychange", () => {
      if (!leaving) this.changes.seen(document.hidden);
    });
    const choice = get<HTMLSelectElement>("sound-try");
    choice.value = call.sound.trying; // The browser may fill in what was chosen before a reload.
    choice.onchange = () => {
      call.sound.tryOut(choice.value as Try);
      this.look();
    };
    get("write-seen").onclick = () => this.writeSeen();
    get("copy-facts").onclick = () => copy(copyText(this.sections()), get("copied"));
  }

  show(on: boolean): void {
    if (on === (this.timer !== undefined)) return;
    if (!on) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    setText(get("copied"), "");
    this.timer = setInterval(() => this.look(), EVERY_MS);
    this.look();
    void this.askNewest();
  }

  goTo(session: string): void {
    const section = this.part(`session ${session}`);
    section?.scrollIntoView({ block: "start" });
    section?.querySelector("h3")!.focus({ preventScroll: true });
  }

  /** Into the text field, where the user can read and send it. What is written there stays. */
  private writeSeen(): void {
    const field = get("typing").querySelector("textarea")!;
    field.value = [field.value, this.changes.lastSeen()].filter(Boolean).join("\n");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    get<HTMLDialogElement>("window").close();
  }

  private sections(): Section[] {
    return debugSections(this.call, this.changes, this.measured, this.newest, this.link);
  }

  private look(): void {
    get("write-seen").hidden = !this.call.inCall || !this.changes.lastSeen();
    this.draw();
    void this.askLink();
  }

  private async askLink(): Promise<void> {
    const numbers = await this.link.numbers?.().catch(() => undefined);
    this.measured = this.measure.take(numbers, performance.now());
  }

  private async askNewest(): Promise<void> {
    try {
      const answer = await fetch(`version.json?at=${Date.now()}`, { cache: "no-store" });
      this.newest = String((await answer.json()).version);
    } catch {
      this.newest = undefined; // Without a network nobody knows it.
    }
  }

  private part(id: string): HTMLElement | undefined {
    return [...this.list.children].find((one) => (one as HTMLElement).dataset.key === id) as
      HTMLElement | undefined;
  }

  private draw(): void {
    match(this.list, this.sections(), (section) => section.id, newSection, drawSection);
  }
}

function newSection(): HTMLElement {
  const title = make("h3");
  title.tabIndex = -1;
  return make("section", {}, title, make("dl"));
}

function drawSection(element: HTMLElement, { title, facts }: Section): void {
  write(element.querySelector("h3")!, title);
  match(element.querySelector("dl")!, facts, (fact) => fact.key, newFact, drawFact);
}

const newFact = () => make("div", {}, make("dt"), make("dd"));

function drawFact(element: HTMLElement, { label, text }: Fact): void {
  write(element.firstElementChild as HTMLElement, label);
  write(element.lastElementChild as HTMLElement, text);
}

/** Changing or moving selected text would end the selection, so it waits until it is over. */
function isSelected(element: HTMLElement): boolean {
  const selection = getSelection();
  return !!selection && !selection.isCollapsed && selection.containsNode(element, true);
}

function write(element: HTMLElement, text: string): void {
  if (element.textContent !== text && !isSelected(element)) element.textContent = text;
}

/** Makes the children fit the list. What stays is never taken out or moved. */
function match<T>(
  parent: HTMLElement,
  list: T[],
  keyOf: (one: T) => string,
  create: () => HTMLElement,
  draw: (element: HTMLElement, one: T) => void,
): void {
  const wanted = new Set(list.map(keyOf));
  const there = new Map<string, HTMLElement>();
  for (const child of [...parent.children] as HTMLElement[]) {
    const key = child.dataset.key!;
    if (wanted.has(key)) there.set(key, child);
    else if (!isSelected(child)) child.remove();
  }
  let next = parent.firstElementChild;
  for (const one of list) {
    const key = keyOf(one);
    while (next && !wanted.has((next as HTMLElement).dataset.key!)) next = next.nextElementSibling;
    let element = there.get(key);
    if (!element) {
      element = create();
      element.dataset.key = key;
      there.set(key, element);
    }
    if (element === next) next = next.nextElementSibling;
    else parent.insertBefore(element, next);
    draw(element, one);
  }
}
