// What is on the screen, and choosing a task. Knows nothing about connections.
import { type Board, STATES, type Task } from "../src/messages.ts";

const NOTICE_MS = 6000;
const EMPTY = {
  "in-progress": "Nothing in progress",
  blocked: "Nothing blocked",
  next: "Nothing waiting",
  done: "Nothing done yet",
};

const one = (selector: string) => document.querySelector<HTMLElement>(selector)!;

const columns = () => [...document.querySelectorAll<HTMLElement>(".column")];
/** Otherwise one is below the other, and the page scrolls. */
const beside = () => columns()[0]!.offsetLeft !== columns()[1]!.offsetLeft;

/** How high a list has to be for as many whole rows as there is room for, but at least one. */
function heightIn(room: number, list: HTMLElement): number {
  const style = getComputedStyle(list);
  const around = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const heights = [...list.children].map((row) => row.getBoundingClientRect().height);
  // Every page of the list is as high, so the highest row has to fit as well.
  const least = around + Math.max(...heights);
  let height = around - parseFloat(style.rowGap);
  let best = least;
  for (const one of heights) {
    height += one + parseFloat(style.rowGap);
    if (height > room) break;
    best = Math.max(least, height);
  }
  return Math.ceil(best);
}

/** Not on another page of its list. */
function inSight(row: HTMLElement): boolean {
  const list = row.closest("ul")!.getBoundingClientRect();
  const { left, right } = row.getBoundingClientRect();
  return left >= list.left - 1 && right <= list.right + 1;
}

export class View {
  private notices: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly chosen: (number: number) => void) {
    document.addEventListener("keydown", (event) => this.key(event));
    addEventListener("resize", () => {
      this.fit();
      this.focus(this.focused);
    });
  }

  status(text: string, kind: "live" | "waiting" | "problem"): void {
    one("#status").textContent = text;
    one("#status").dataset.kind = kind;
  }

  waiting(text: string): void {
    one("#waiting").textContent = text;
  }

  notice(text: string): void {
    one("#notice").textContent = text;
    clearTimeout(this.notices);
    this.notices = setTimeout(() => (one("#notice").textContent = ""), NOTICE_MS);
  }

  show({ title, tasks, counts }: Board): void {
    const focused = this.focused?.dataset.number;
    one("#title").textContent = title;
    for (const state of STATES) {
      const section = one(`section[data-state="${state}"]`);
      section.querySelector<HTMLElement>(".count")!.dataset.all = String(counts[state] ?? 0);
      const rows = tasks.filter((task) => task.state === state).map((task) => this.row(task));
      if (rows.length === 0) {
        const none = document.createElement("li");
        none.className = "none";
        none.textContent = EMPTY[state];
        rows.push(none);
      }
      const list = section.querySelector("ul")!;
      list.replaceChildren(...rows);
      list.scrollLeft = 0;
    }
    one("#waiting").hidden = true;
    one("#board").hidden = false;
    this.fit();
    // The same task stays chosen, also when it has moved to another part.
    if (focused) this.focus(this.rows().find(({ dataset }) => dataset.number === focused));
  }

  private row({ number, title }: Task): HTMLLIElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "task";
    button.dataset.number = String(number);
    for (const [kind, text] of [
      ["number", `#${number}`],
      ["name", title],
    ] as const) {
      const span = document.createElement("span");
      span.className = kind;
      span.textContent = text;
      button.append(span);
    }
    button.addEventListener("click", () => {
      this.focus(button);
      this.chosen(number);
    });
    const item = document.createElement("li");
    item.append(button);
    return item;
  }

  /** The upper list of a column gets its room first; the lower one always keeps one task. */
  private fit(): void {
    for (const column of columns()) {
      const [upper, lower] = column.querySelectorAll("ul") as unknown as [HTMLElement, HTMLElement];
      for (const list of [upper, lower]) list.style.height = "";
      if (!beside()) continue;
      const headings = [upper, lower]
        .map((list) => list.parentElement!.offsetHeight - list.offsetHeight)
        .reduce((a, b) => a + b);
      const room = column.clientHeight - headings - parseFloat(getComputedStyle(column).rowGap);
      const first = heightIn(room - heightIn(0, lower), upper);
      upper.style.height = `${first}px`;
      lower.style.height = `${heightIn(room - first, lower)}px`;
    }
    this.count();
  }

  /** "12", or "5–8 of 12" when not all of them are to be seen. */
  private count(): void {
    for (const count of document.querySelectorAll<HTMLElement>(".count")) {
      const all = count.dataset.all ?? "";
      const rows = this.rows(count.closest("section")!);
      const seen = rows.flatMap((row, index) => (inSight(row) ? [index + 1] : []));
      const [from, to] = [seen[0], seen.at(-1)];
      const some = from && String(seen.length) !== all;
      count.textContent = some ? `${from === to ? from : `${from}–${to}`} of ${all}` : all;
    }
  }

  private get focused(): HTMLElement | undefined {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.matches(".task") ? active : undefined;
  }

  private rows(within: ParentNode = document): HTMLElement[] {
    return [...within.querySelectorAll<HTMLElement>(".task")];
  }

  private focus(row: HTMLElement | undefined): void {
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    this.count();
  }

  /** Enter presses the button by itself. */
  private key(event: KeyboardEvent): void {
    if (!event.key.startsWith("Arrow") || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const from = this.focused;
    if (!from) return this.focus(this.rows()[0]);
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const rows = this.rows(beside() ? from.closest(".column")! : document);
      return this.focus(rows[rows.indexOf(from) + (event.key === "ArrowUp" ? -1 : 1)]);
    }
    if (!beside()) return;
    const top = from.getBoundingClientRect().top;
    const away = (row: HTMLElement) => Math.abs(row.getBoundingClientRect().top - top);
    const others = this.rows(columns()[event.key === "ArrowLeft" ? 0 : 1]).filter(inSight);
    if (others.includes(from)) return;
    this.focus(others.sort((a, b) => away(a) - away(b))[0]);
  }
}
