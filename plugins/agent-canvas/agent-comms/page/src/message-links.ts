// Links to a message. One is the page's address with the call's code, and the message
// behind the "#". Only there: a change before the "#" loads the page anew, and the call would end.
// The other is written by a session, `[text](message:3f9a2c1)`, and has no code in it. Both name the
// message by the beginning of its UUID.

import { get, setText } from "./dom.ts";
import type { Entry } from "./frames.ts";
import { pathOf } from "./view-address.ts";
import { cleanCode } from "./weak-code.ts";

const NAME = "message";
const COPIED = "Link copied. It has the code of the call in it.";
const NOT_COPIED = "The browser didn't allow copying.";
export const NOT_HERE = "The message of this link isn't in this chat.";
export const MORE_THAN_ONE = "This link fits more than one message.";
/** So long a note and the frame around a message stay. */
const SHOWN_MS = 5_000;

const SHORT = 7;
const WHOLE = 36;
/** The beginning of a UUID, or all of it */
const PART = /^[\da-f]{7}([\da-f](-[\da-f-]{0,27})?)?$/;
const partOf = (text: string) => (PART.test(text.toLowerCase()) ? text.toLowerCase() : "");

/** What a session's link says of its message. */
export function messageIn(target: string): string {
  return target.startsWith(NAME + ":") ? partOf(target.slice(NAME.length + 1)) : "";
}

/** The messages that a link can mean. Only with exactly one it leads anywhere. */
export const fitting = (part: string, entries: Entry[]): Entry[] =>
  part ? entries.filter(({ uuid }) => uuid?.startsWith(part)) : [];

/** Seven characters, or as many as it takes to mean only this one. */
export function shortOf(uuid: string, entries: Entry[]): string {
  let length = SHORT;
  const isShared = () =>
    fitting(uuid.slice(0, length), entries).some((entry) => entry.uuid !== uuid);
  while (length < WHOLE && isShared()) length += 1;
  return uuid.slice(0, length);
}

export function linkTo(message: string, code: string): string {
  const address = new URL(location.href);
  address.search = new URLSearchParams({ code }).toString();
  address.hash = new URLSearchParams({ [NAME]: message }).toString();
  return address.href;
}

/** The message that the address leads to. It has to be read before the page sets it back. */
export function messageInHash(hash: string): string {
  return partOf(new URLSearchParams(hash.slice(1)).get(NAME) ?? "");
}

/** The message a link leads to, if it is an address of this page. Otherwise empty. */
export function messageOfLink(target: string, page: URL | Location = location): string {
  if (!target.includes(NAME + "=") || !URL.canParse(target)) return "";
  const link = new URL(target);
  return pathOf(link) === pathOf(page) ? messageInHash(link.hash) : "";
}

const linksIn = (message: Element) =>
  message.querySelectorAll<HTMLElement>("span[data-to-message]");

/** Makes links of the messages that are in the chat now, and text of the others. */
export function drawMessageLinks(message: Element, isHere: (part: string) => boolean): void {
  for (const link of linksIn(message)) {
    if (isHere(link.dataset.toMessage!)) {
      link.setAttribute("role", "link");
      link.tabIndex = 0;
    } else {
      link.removeAttribute("role");
      link.removeAttribute("tabindex");
    }
  }
}

/** A press on a link in the chat leads to its message. With a key held, or to another call, an
 *  address opens as any other. */
export function goByPress(
  entries: HTMLElement,
  code: () => string,
  goTo: (message: string) => void,
): void {
  const press = (event: Event) => {
    const { ctrlKey, metaKey, shiftKey, altKey } = event as MouseEvent | KeyboardEvent;
    const link = (event.target as Element).closest<HTMLElement>(
      "[data-to-message]:is([role=link], a)",
    );
    if (!link) return;
    if (link instanceof HTMLAnchorElement) {
      if (ctrlKey || metaKey || shiftKey || altKey) return;
      const other = new URL(link.href).searchParams.get("code");
      if (other && cleanCode(other) !== cleanCode(code())) return;
    }
    event.preventDefault();
    goTo(link.dataset.toMessage!);
  };
  entries.addEventListener("click", press);
  entries.addEventListener("keydown", (event) => event.key === "Enter" && press(event));
}

let noteEnds: ReturnType<typeof setTimeout> | undefined;

/** A short sentence at the lower edge of the chat, over it, so that nothing moves. */
export function note(text: string): void {
  const element = get("link-note");
  clearTimeout(noteEnds);
  setText(element, text);
  noteEnds = setTimeout(() => setText(element, ""), SHOWN_MS);
}

/** A press on the time copies the link. The first tap of a finger shows the whole time, because a
 *  finger can't point at it. */
export function copyByPress(when: HTMLElement, link: () => string): void {
  let onlyShows = false;
  when.onpointerdown = ({ pointerType }) => {
    onlyShows = pointerType === "touch" && document.activeElement !== when;
    when.dataset.pressed = "";
  };
  // The Tab key that has led here is let go here, too. Others, such as Cmd, say nothing about the time.
  when.onkeyup = ({ key }) => {
    if (/^(Tab|Enter|Arrow)/.test(key)) delete when.dataset.pressed;
  };
  when.onblur = () => delete when.dataset.copied;
  when.onclick = () => {
    when.focus(); // Safari doesn't do that by itself.
    const first = onlyShows;
    onlyShows = false; // A key comes without a pointer.
    const address = first ? "" : link();
    if (!address) return;
    when.dataset.copied = "";
    // Without a safe address the browser has no clipboard at all.
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(address))
      .then(
        () => note(COPIED),
        () => note(NOT_COPIED),
      );
  };
}

let marked: string | undefined;
let markEnds: ReturnType<typeof setTimeout> | undefined;

/** A frame around the message for a moment, and only around one. */
export function mark(message: HTMLElement): void {
  clearTimeout(markEnds);
  const end = () => get("entries").querySelector(".linked")?.classList.remove("linked");
  end();
  marked = message.dataset.id;
  message.classList.add("linked");
  markEnds = setTimeout(() => {
    marked = undefined;
    end();
  }, SHOWN_MS);
}

/** The message may be drawn anew meanwhile, for example when older ones come in above it. */
export function keepMark(message: HTMLElement): void {
  if (marked && message.dataset.id === marked) message.classList.add("linked");
}
