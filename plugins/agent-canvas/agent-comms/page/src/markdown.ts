// A small Markdown reader for replies. It makes elements and text nodes only, never
// HTML from text, and loads nothing. Every piece of text knows its place in the source, so the
// part of a reply that was not heard can be crossed out.

import { messageIn, messageOfLink } from "./message-links.ts";
import { taskIn } from "./task-links.ts";
import { linkToTask, taskOfLink } from "./view-address.ts";

type Line = { text: string; at: number };

const SAFE_LINK = /^https?:\/\//i;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DEEPEST = 8;

export type Heard = { upTo: number; stop?: () => Node };

class Reader {
  private stopped = false;
  constructor(private heard?: Heard) {}

  /** Adds text, and crosses out what comes after the last character that was heard. */
  text(parent: Node, text: string, at: number): void {
    if (!text) return;
    const upTo = this.heard ? this.heard.upTo - at : Infinity;
    if (upTo >= text.length) return void parent.appendChild(document.createTextNode(text));
    const cut = Math.max(0, upTo);
    if (cut > 0) parent.appendChild(document.createTextNode(text.slice(0, cut)));
    if (!this.stopped) {
      this.stopped = true;
      if (this.heard?.stop) parent.appendChild(this.heard.stop());
    }
    const rest = document.createElement("del");
    rest.className = "unheard";
    rest.textContent = text.slice(cut);
    parent.appendChild(rest);
  }

  inline(parent: Node, text: string, at: number, depth = 0): void {
    // Code, link or picture, bare address, bold, crossed out, italic. The first that fits counts.
    const token =
      /(`+)([^`]|[^`].*?[^`])\1(?!`)|!?\[([^\]]*)\]\(\s*<?([^\s)>]*)>?(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_])|(\*\*|__)(?=\S)(.+?)(?<=\S)\6|~~(?=\S)(.+?)(?<=\S)~~|(?<![\w*])([*_])(?=[^\s*_])(.+?)(?<=[^\s])\9(?![\w*])/gs;
    let from = 0;
    for (;;) {
      token.lastIndex = from;
      const match = depth < DEEPEST ? token.exec(text) : null;
      if (!match) return this.text(parent, text.slice(from), at + from);
      const start = match.index;
      this.text(parent, text.slice(from, start), at + from);
      const [whole, ticks, code, label, target, bare, , bold, crossed, , italic] = match;
      const wrap = (tag: string, inner: string, plain = false) => {
        const element = document.createElement(tag);
        const place = at + start + Math.max(0, whole.indexOf(inner, inner === target ? 1 : 0));
        if (plain) this.text(element, inner, place);
        else this.inline(element, inner, place, depth + 1);
        parent.appendChild(element);
        return element;
      };
      if (ticks) wrap("code", code!, true);
      else if (bare) this.link(wrap("a", bare, true), bare);
      else if (bold) wrap("strong", bold);
      else if (crossed) wrap("s", crossed);
      else if (italic) wrap("em", italic);
      else if (SAFE_LINK.test(target!)) this.link(wrap("a", label || target!, true), target!);
      else {
        const element = wrap("span", label || target || whole, true);
        const task = taskIn(target ?? "");
        if (task) element.dataset.toTask = task;
        const message = messageIn(target ?? "");
        if (message) element.dataset.toMessage = message;
      }
      from = start + whole.length;
    }
  }

  private link(element: HTMLElement, target: string): void {
    const link = element as HTMLAnchorElement;
    const task = taskOfLink(target);
    if (task) {
      // It opens in this page. In a new tab, or copied, it is an address like any other.
      link.href = linkToTask(task);
      link.dataset.toTask = task;
      return;
    }
    const message = messageOfLink(target);
    if (message) link.dataset.toMessage = message;
    link.href = target;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }

  blocks(parent: Node, lines: Line[], depth = 0): void {
    let i = 0;
    const make = (tag: string, into: Node = parent) =>
      into.appendChild(document.createElement(tag));
    while (i < lines.length) {
      const line = lines[i]!;
      if (!line.text.trim()) {
        i++;
        continue;
      }
      const fence = FENCE.exec(line.text);
      if (fence) {
        const code = make("code", make("pre")) as HTMLElement;
        if (fence[2]) code.dataset.language = fence[2].toLowerCase();
        for (i++; i < lines.length && !lines[i]!.text.trim().startsWith(fence[1]!); i++) {
          this.text(code, lines[i]!.text + "\n", lines[i]!.at);
        }
        i++;
        continue;
      }
      const heading = HEADING.exec(line.text);
      if (heading) {
        // The page has headings of its own, so those in a reply are kept small.
        const element = make("p");
        element.className = "heading";
        this.inline(element, heading[2]!, line.at + line.text.indexOf(heading[2]!));
        i++;
        continue;
      }
      if (RULE.test(line.text)) {
        make("hr");
        i++;
        continue;
      }
      if (line.text.includes("|") && TABLE_RULE.test(lines[i + 1]?.text ?? "")) {
        i = this.table(parent, lines, i);
        continue;
      }
      if (depth < DEEPEST && /^\s{0,3}>/.test(line.text)) {
        const inner: Line[] = [];
        for (; i < lines.length && /^\s{0,3}>/.test(lines[i]!.text); i++) {
          const skip = /^\s{0,3}>\s?/.exec(lines[i]!.text)![0].length;
          inner.push({ text: lines[i]!.text.slice(skip), at: lines[i]!.at + skip });
        }
        this.blocks(make("blockquote"), inner, depth + 1);
        continue;
      }
      if (depth < DEEPEST && LIST.test(line.text)) {
        i = this.list(parent, lines, i, depth);
        continue;
      }
      const paragraph = make("p");
      for (let first = true; i < lines.length && lines[i]!.text.trim(); i++, first = false) {
        if (!first && this.startsBlock(lines, i)) break;
        if (!first) make("br", paragraph);
        const skip = lines[i]!.text.length - lines[i]!.text.trimStart().length;
        this.inline(paragraph, lines[i]!.text.slice(skip), lines[i]!.at + skip);
      }
    }
  }

  private startsBlock(lines: Line[], i: number): boolean {
    const text = lines[i]!.text;
    return (
      [FENCE, HEADING, RULE, LIST].some((pattern) => pattern.test(text)) ||
      /^\s{0,3}>/.test(text) ||
      (text.includes("|") && TABLE_RULE.test(lines[i + 1]?.text ?? ""))
    );
  }

  private list(parent: Node, lines: Line[], i: number, depth: number): number {
    const first = LIST.exec(lines[i]!.text)!;
    const indent = first[1]!.length;
    const ordered = /\d/.test(first[2]!);
    const list = document.createElement(ordered ? "ol" : "ul");
    if (ordered) (list as HTMLOListElement).start = parseInt(first[2]!, 10);
    parent.appendChild(list);
    while (i < lines.length) {
      const item = LIST.exec(lines[i]!.text);
      if (!item || item[1]!.length < indent || /\d/.test(item[2]!) !== ordered) break;
      const skip = lines[i]!.text.length - item[3]!.length;
      const inner: Line[] = [{ text: item[3]!, at: lines[i]!.at + skip }];
      for (i++; i < lines.length; i++) {
        const { text, at } = lines[i]!;
        const space = text.length - text.trimStart().length;
        const goesOn = text.trim() ? space > indent : /^\s+\S/.test(lines[i + 1]?.text ?? "");
        if (!goesOn) break;
        const cut = Math.min(space, skip);
        inner.push({ text: text.slice(cut), at: at + cut });
      }
      const element = document.createElement("li");
      list.appendChild(element);
      const box = /^\[([ xX])\]\s+/.exec(inner[0]!.text);
      if (box) {
        element.className = "check";
        inner[0] = { text: inner[0]!.text.slice(box[0].length), at: inner[0]!.at + box[0].length };
      }
      this.blocks(element, inner, depth + 1);
      if (box) {
        const mark = document.createElement("span");
        mark.className = "box";
        mark.textContent = box[1] === " " ? "☐ " : "☑ ";
        // Inside the first paragraph, which stays the first thing in the line as in any list.
        const first = element.firstElementChild;
        (first?.matches("p") ? first : element).prepend(mark);
      }
      // A list goes on after one empty line.
      if (!lines[i]?.text.trim() && LIST.test(lines[i + 1]?.text ?? "")) i++;
    }
    return i;
  }

  private table(parent: Node, lines: Line[], i: number): number {
    const box = document.createElement("div");
    box.className = "table";
    box.tabIndex = 0; // So that a wide table can be scrolled with the keyboard.
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "Table");
    const table = box.appendChild(document.createElement("table"));
    parent.appendChild(box);
    const row = (line: Line, tag: string, into: Node) => {
      const tr = into.appendChild(document.createElement("tr"));
      let at = line.at;
      const cells = line.text.split(/(?<!\\)\|/).map((text) => {
        const cell = { text, at };
        at += text.length + 1;
        return cell;
      });
      if (!cells[0]!.text.trim()) cells.shift();
      if (cells.length && !cells[cells.length - 1]!.text.trim()) cells.pop();
      for (const { text, at } of cells) {
        const skip = text.length - text.trimStart().length;
        this.inline(tr.appendChild(document.createElement(tag)), text.trim(), at + skip);
      }
    };
    row(lines[i]!, "th", table.appendChild(document.createElement("thead")));
    const body = table.appendChild(document.createElement("tbody"));
    for (i += 2; i < lines.length && lines[i]!.text.includes("|"); i++) row(lines[i]!, "td", body);
    return i;
  }
}

export function markdown(text: string, heard?: Heard): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let at = 0;
  const lines = text.split("\n").map((raw) => {
    const line = { text: raw.replace(/\r$/, ""), at };
    at += raw.length + 1;
    return line;
  });
  new Reader(heard).blocks(fragment, lines);
  return fragment;
}

/** The same marks for text without Markdown. */
export function plain(text: string, heard?: Heard): DocumentFragment {
  const result = document.createDocumentFragment();
  new Reader(heard).text(result, text, 0);
  return result;
}
