// The list of canvases above the view. It knows no connection, so any page can have it above its view.
import type { Names } from "./canvases.ts";

const el = (tag: string, of = "", ...inside: (Node | string)[]) => {
  const made = document.createElement(tag);
  if (of) made.className = of;
  made.append(...inside);
  return made;
};

/** Today only the time, otherwise the day as well. */
function when(changed: number): string {
  const then = new Date(changed);
  const time = then.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (then.toDateString() === new Date().toDateString()) return time;
  return `${then.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/** `chosen`: the older one that this device shows; empty for the one that everybody sees now. `choose`
 *  gets the same. With fewer than two canvases there is nothing to choose, and `root` stays hidden. */
export function showNames(
  root: HTMLElement,
  { live, list, more }: Names,
  chosen: string,
  choose: (id: string) => void,
): void {
  root.hidden = list.length < 2 && !chosen;
  if (root.hidden) return root.replaceChildren();
  const scrolled = root.querySelector(".all")?.scrollLeft ?? 0;
  const focused = (document.activeElement as HTMLElement | null)?.dataset.canvas;
  const shown = chosen || live;
  const buttons = list.map(({ id, name }) => {
    const button = el("button", id === live ? "live" : "", el("span", "", name));
    button.dataset.canvas = id;
    if (id === live) button.append(el("small", "", "now"));
    if (id === shown) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => choose(id === live ? "" : id));
    return button;
  });
  // Nothing is live if what is shown now has no name of its own.
  const older = chosen && list.find((one) => one.id === chosen);
  const note = el("p", "note");
  if (chosen) {
    const back = el("button", "back", "Back to now");
    back.addEventListener("click", () => choose(""));
    const time = older && older.changed ? `Last changed ${when(older.changed)}` : "An older one";
    note.append(el("span", "", time), back);
  }
  const all = el("div", "all", ...buttons, ...(more > 0 ? [el("small", "", `${more} more`)] : []));
  root.classList.add("canvas-names");
  root.setAttribute("aria-label", "Canvases");
  root.replaceChildren(all, ...(chosen ? [note] : []));
  all.scrollLeft = scrolled;
  if (focused) buttons.find((one) => one.dataset.canvas === focused)?.focus();
}
