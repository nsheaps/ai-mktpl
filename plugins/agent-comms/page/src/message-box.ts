// A text field with a send button inside it. Text in, text out, send: nothing else of the page is
// known here, so that another editor can take its place later.

import { make, setText } from "./dom.ts";

const MOST = 20_000;
const DART = "M3.5 4 21 12 3.5 20 7 12z";

export type MessageBoxOptions = {
  /** What it is for, seen while it is empty and said by a screen reader. */
  label: string;
  send(text: string): void;
  /** After each change by the user. */
  changed?(text: string): void;
};

export class MessageBox {
  readonly element: HTMLFormElement;
  readonly field: HTMLTextAreaElement;
  private button: HTMLButtonElement;
  private problem = make("p", { class: "too-long" });

  constructor(private options: MessageBoxOptions) {
    this.field = make("textarea");
    this.field.rows = 1;
    this.field.placeholder = options.label;
    this.field.setAttribute("aria-label", options.label);
    this.field.setAttribute("enterkeyhint", onPhone() ? "enter" : "send");
    this.button = make("button", { type: "submit" }, icon(DART));
    this.button.setAttribute("aria-label", "Send");
    this.button.title = "Send";
    this.problem.setAttribute("role", "status");
    const box = make("div", { class: "box" }, this.field, this.button);
    this.element = make("form", { class: "message-box" }, box, this.problem);
    this.element.onsubmit = (event) => {
      event.preventDefault();
      this.send();
    };
    this.field.oninput = () => {
      this.fit();
      options.changed?.(this.field.value);
    };
    this.field.onkeydown = (event) => {
      if (onPhone()) return; // No Shift+Enter there: Enter makes a new line, the icon sends.
      // While an input method puts a character together, Enter belongs to it (229 is Safari's way).
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      this.send();
    };
    // Its height is only known once it is seen.
    new ResizeObserver(() => this.fit()).observe(box);
    this.fit();
  }

  get text(): string {
    return this.field.value;
  }

  set text(text: string) {
    if (this.field.value === text) return;
    this.field.value = text;
    this.fit();
  }

  private send(): void {
    if (this.button.disabled) return;
    const text = this.field.value.trim();
    this.text = "";
    this.options.changed?.("");
    this.options.send(text);
  }

  private fit(): void {
    const { field } = this;
    const { length } = field.value;
    this.button.disabled = !field.value.trim() || length > MOST;
    const over = length - MOST;
    setText(this.problem, over > 0 ? `Too long by ${over} characters. Nothing was cut off.` : "");
    field.style.height = "auto";
    if (field.scrollHeight) field.style.height = `${field.scrollHeight + 2}px`;
  }
}

/** Fingers and no mouse: a phone or a tablet. */
const onPhone = () => matchMedia("(hover: none) and (pointer: coarse)").matches;

export function icon(shape: string): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", shape);
  svg.append(path);
  return svg;
}

/** Text that could not be sent comes back, in front of what has been written since. */
export const withReturned = (returned: string, now: string) =>
  now.trim() ? `${returned}\n\n${now}` : returned;

/** The same for several texts, which stay in their order. */
export class Returned {
  private before = "";

  add(text: string, now: string): string {
    const { before } = this;
    const rest = now.slice(before.length);
    const untouched = before && now.startsWith(before) && (!rest || rest.startsWith("\n\n"));
    this.before = untouched ? `${before}\n\n${text}` : text;
    return untouched ? this.before + rest : withReturned(text, now);
  }
}
