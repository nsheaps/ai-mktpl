export function get<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no #${id}`);
  return element as T;
}

type Fields = { class?: string; text?: string; type?: string };

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  fields: Fields = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (fields.class) element.className = fields.class;
  if (fields.type) element.setAttribute("type", fields.type);
  if (fields.text !== undefined) element.textContent = fields.text;
  element.append(...children);
  return element;
}

/** After a window has closed. The browser tells of it late: the user may be writing by then. */
export function focusUnlessWriting(element: HTMLElement | null, options?: FocusOptions): void {
  if (!document.activeElement?.closest("input:not([type=checkbox]), textarea, dialog[open]"))
    element?.focus(options);
}

/** The X closes a window, and so does a press beside it, but not one that began inside, such as
    marking a text. The Escape key does it by itself. */
export function closeByPress(window: HTMLDialogElement): void {
  const isBeside = ({ target, clientX: x, clientY: y }: MouseEvent) => {
    const { left, right, top, bottom } = window.getBoundingClientRect();
    return target === window && (x < left || x > right || y < top || y > bottom);
  };
  window.querySelector<HTMLElement>(".close")!.onclick = () => window.close();
  let began = false;
  window.addEventListener("pointerdown", (event) => (began = isBeside(event)));
  window.addEventListener("click", (event) => began && isBeside(event) && window.close());
}

/** Changes the text only if it is different, so that screen readers don't repeat it. */
export function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** Copies and says in `answer` how it went. */
export function copy(text: string, answer: HTMLElement): void {
  navigator.clipboard.writeText(text).then(
    () => setText(answer, "Copied."),
    () => setText(answer, "The browser didn't allow copying."),
  );
}

/** Only what is really in the table: "constructor" is a word like any other. */
export function lookUp<T>(table: Record<string, T>, key: string | undefined): T | undefined {
  return key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** A narrow or low window, such as a phone: the same condition as in style.css. */
export const small = () => matchMedia("(max-width: 40rem), (max-height: 30rem)");

/** While something glides, `scroll` comes with every picture, so more often than this. */
export const GLIDE_MS = 200;

/** A finger that moves less than this has tapped, not swiped. */
const TAP_PX = 10;

/** A tap anywhere. Safari on an iPhone may send no click for one on an empty place; where it does,
    the click comes as well. A swipe is no tap.
    https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/HandlingEvents/HandlingEvents.html
    https://webkit.org/blog/13862/the-user-activation-api/ */
export function onTap(tapped: (event: TouchEvent) => void): void {
  let from: Touch | undefined;
  const quietly = { capture: true, passive: true };
  document.addEventListener("touchstart", (event) => void (from = event.touches[0]), quietly);
  document.addEventListener(
    "touchend",
    (event) => {
      const to = event.changedTouches[0];
      if (from && to && Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) < TAP_PX)
        tapped(event);
    },
    quietly,
  );
}
