// Tasks beside the call. A part of its own, so that it can be moved.

import { type Call, type Comment } from "./call.ts";
import { isUnsure, notTaken } from "./call-error.ts";
import { closeByPress, focusUnlessWriting, get, make, setText, small } from "./dom.ts";
import type { Frame, Need, Task } from "./frames.ts";
import { markdown } from "./markdown.ts";
import { TASK } from "./notices.ts";
import { pressed } from "./task-links.ts";
import { linkToTask } from "./view-address.ts";
import { MessageBox, Returned, withReturned } from "./message-box.ts";
import {
  loadAnswered,
  loadFolds,
  loadTaskTexts,
  saveAnswered,
  saveFolds,
  saveTaskTexts,
} from "./storage.ts";

/** The four states that are shown, in their order, with their own marks. */
const MARK = {
  doing: ["▶️", "in progress"],
  blocked: ["🛑", "blocked"],
  next: ["🔜", "to do"],
  done: ["✅", "done"],
} as const;
type Shown = keyof typeof MARK;
const ORDER = Object.keys(MARK) as Shown[];
const BY_USER = ["👤", "blocked by you"] as const;

const isByUser = (task: Partial<Task>) => task.blockedOn === "user" && task.state !== "done";
/** Sessions know more states. What rests is blocked for the user, and the rest is still to do. */
function shownState(task: Partial<Task>): Shown {
  if (task.state === "done") return "done";
  if (isByUser(task) || ["blocked", "hold", "paused"].includes(task.state ?? "")) return "blocked";
  return task.state === "doing" ? "doing" : "next";
}
const markOf = (task: Partial<Task>) => (isByUser(task) ? BY_USER : MARK[shownState(task)]);

const key = (task: string, need: string) => JSON.stringify([task, need]);
const taskOf = (place: string): string => JSON.parse(place)[0];

type Row = Pick<Task, "id" | "title"> & Partial<Task>;

const rank = (task: Row) => ORDER.indexOf(shownState(task));
/** Tasks in the same state keep the session's order. */
const byState = (tasks: Row[]) => [...tasks].sort((a, b) => rank(a) - rank(b));
const newestFirst = (tasks: Row[]) => [...tasks].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));

/** `failed`: it was not taken, and the user has done nothing about it yet. `unsure`: or it was, and
 *  the call ended before anybody said so. */
type Answer = { text: string; sent: string; failed?: boolean; unsure?: boolean };

/** Longer than a press. After it the list is drawn in any case, so that it never stays old. */
const PRESS_MS = 1_000;
/** So long after a finger is lifted its click can still come. The browser looks only then what is there. */
const CLICK_MS = 300;

export class TasksView {
  /** Its window has opened or closed, by whatever way. */
  onOpened: (id: string) => void = () => {};
  onClosed: () => void = () => {};
  private window = get<HTMLDialogElement>("task");
  private comment: MessageBox;
  /** The fields for answers of the open task, by need. */
  private boxes = new Map<string, MessageBox>();
  private open = "";
  /** It has been in the list since its window was opened. */
  private seen = false;
  /** Its texts for points that are gone have been looked for, which takes the list. */
  private gathered = false;
  /** The link in the chat that has opened it, if it was one. */
  private link?: () => HTMLElement | undefined;
  private shownKey = "";
  /** Half-written and sent answers, by task and need. Neither a new list nor a reload wipes them. */
  private answers = new Map<string, Answer>(loadTaskTexts());
  private returned = new Map<string, Returned>();
  /** What was answered, by task and need. It stays until the session removes the point. */
  private answered = loadAnswered();
  private folds = loadFolds();
  /** Something in the list is being pressed. If it were drawn anew now, the press would be lost. */
  private pressed = false;
  /** It has to be drawn after the press. */
  private late = false;

  constructor(private call: Call) {
    closeByPress(this.window);
    this.remember(get<HTMLDetailsElement>("tasks"), "tasks", true);
    this.window.onclose = () => {
      if (this.window.open) return; // It comes late: a task may be open again by now.
      const from = this.open;
      const link = this.link?.();
      this.onClosed();
      this.open = "";
      this.draw(); // A finished task may have a text now, or none any more.
      // The browser goes back to the row it came from, but the list has been drawn anew.
      // The chat stays where it is, also if something new has come meanwhile.
      if (link) focusUnlessWriting(link, { preventScroll: true });
      else focusUnlessWriting(this.placeOf(from));
    };
    // Links to other tasks: in the text of one, and in what blocks it.
    for (const part of [this.window, get("task-list")])
      part.addEventListener("click", (event) => {
        const link = pressed(event);
        if (!link) return;
        event.preventDefault();
        this.show(link.dataset.toTask!);
      });
    this.comment = new MessageBox({
      label: "Message about this task",
      send: (text) => this.send("", undefined, text),
      changed: (text) => this.write("", text),
    });
    get("task-comment").prepend(this.comment.element);
    this.foldWhenSmall();
    this.waitForPress();
    call.onComment = (comment, result) => this.settled(comment, result);
  }

  /** On a phone the list lies over the chat and is only there when it is wanted. */
  private foldWhenSmall(): void {
    const box = get<HTMLDetailsElement>("tasks");
    const fold = () => (box.open = !small().matches && (this.folds.get("tasks") ?? true));
    fold();
    small().addEventListener("change", fold);
    document.addEventListener("pointerdown", (event) => {
      if (small().matches && !this.window.open && !box.contains(event.target as Node)) fold();
    });
    box.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !small().matches || !box.open) return;
      fold();
      box.querySelector("summary")!.focus();
    });
  }

  /** A press ends when it is let go, wherever that is, or when the finger scrolls. */
  private waitForPress(): void {
    const list = get("task-list");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = () => {
      this.pressed = false;
      if (this.late) this.draw();
    };
    const begins = () => {
      this.pressed = true;
      clearTimeout(timer);
      timer = setTimeout(over, PRESS_MS);
    };
    const endsIn = (ms: number) => () => {
      if (!this.pressed) return;
      clearTimeout(timer);
      timer = setTimeout(over, ms);
    };
    list.addEventListener("pointerdown", begins);
    // The space bar presses when it is let go. Held, it repeats itself.
    list.addEventListener("keydown", (event) => event.key === " " && !event.repeat && begins());
    for (const end of ["pointerup", "pointercancel", "keyup", "blur"])
      addEventListener(end, endsIn(CLICK_MS));
    addEventListener("click", endsIn(0)); // It has reached the row by then.
  }

  /** The task whose window is open. */
  get shown(): string {
    return this.window.open ? this.open : "";
  }

  close(): void {
    if (this.window.open) this.window.close();
  }

  /** Empty if it isn't in the list. */
  titleOf(id: string): string {
    return this.call.tasks.find((task) => task.id === id)?.title ?? "";
  }

  get halfWritten(): boolean {
    return [...this.answers.values()].some((one) => one.text.trim() !== "");
  }

  /** The call is over: only what the user wrote and nobody has taken stays. */
  clear(): void {
    for (const [place, { text, failed }] of this.answers) {
      if (!text.trim() && !failed) this.answers.delete(place);
    }
    this.keep();
    this.answered.clear();
    saveAnswered(this.answered);
    this.close();
  }

  /** The session has sent its list. */
  changed(): void {
    if (this.call.inCall) this.forgetSettled(this.call.tasks);
    if (this.shown && !this.gathered) {
      this.gather();
      if (this.gathered) this.comment.text = this.answer("").text;
    }
    this.draw();
  }

  draw(): void {
    this.late = this.pressed;
    if (this.pressed) {
      if (this.open) this.drawWindow();
      return;
    }
    const { tasks } = this.call;
    const left = this.call.tasksLeftOut;
    const { tasksOlder: older, tasksKnown } = this.call;
    const extra: Row[] = this.leftWithText(tasks).map((id) => ({
      id,
      title: `task #${id}, not in the list any more`,
    }));
    get("tasks").hidden = !tasksKnown && tasks.length + left + extra.length === 0;
    const open = tasks.filter((task) => task.state !== "done").length;
    const waiting = tasks.filter((task) => this.waits(task)).length;
    const counts = [open && `${open} open`, waiting && `${waiting} waiting for you`];
    const count = counts.filter(Boolean).join(", ");
    setText(get("task-count"), count && `(${count})`);
    // On a phone it is all there is to see of the list.
    setText(get("tasks-open"), String(open));
    get("tasks").classList.toggle("waits", waiting > 0);
    const list = get("task-list");
    const active = document.activeElement as HTMLElement | null;
    const focused = active?.dataset;
    const linkIn = active?.closest("li")?.querySelector<HTMLElement>("[data-task]")?.dataset.task;
    const sessions = [...new Set(tasks.map((task) => task.session ?? ""))];
    list.replaceChildren(
      ...(extra.length ? [this.rows(extra)] : []),
      ...(sessions.length ? sessions : [""]).flatMap((session) => [
        ...(sessions.length > 1 ? [make("h3", { text: session || "Other tasks" })] : []),
        ...this.group(
          session,
          tasks.filter((task) => (task.session ?? "") === session),
        ),
      ]),
    );
    if (older + left) list.append(make("p", { class: "left-out", text: notShown(older, left) }));
    if (focused?.task) this.placeOf(focused.task)?.focus();
    else if (focused?.toTask && linkIn) {
      const link = `a[data-to-task="${CSS.escape(focused.toTask)}"]`;
      this.rowOf(linkIn)?.parentElement!.querySelector<HTMLElement>(link)?.focus();
    } else if (focused?.fold !== undefined) {
      list.querySelector<HTMLElement>(`[data-fold="${CSS.escape(focused.fold)}"]`)?.focus();
    }
    if (this.open) this.drawWindow();
  }

  /** The tasks of one session: the open ones, and the finished ones folded with their number. */
  private group(session: string, tasks: Task[]): HTMLElement[] {
    // What needs the user, or has a text of theirs, is not folded away, even if it is finished.
    const folded = (task: Task) => task.state === "done" && !this.waits(task) && !this.badge(task);
    const open = tasks.filter((task) => !folded(task));
    const done = tasks.filter(folded);
    const parts: HTMLElement[] = [
      open.length
        ? this.rows(byState(open))
        : make("p", { class: "nothing", text: "Nothing to do." }),
    ];
    if (done.length) {
      const summary = make("summary", { text: `Done (${done.length})` });
      summary.dataset.fold = session;
      const fold = make("details", { class: "done" }, summary, this.rows(newestFirst(done)));
      this.remember(fold, `done ${session}`, false);
      parts.push(fold);
    }
    return parts;
  }

  private rows(tasks: Row[]): HTMLElement {
    return make("ul", {}, ...tasks.map((task) => this.row(task)));
  }

  /** What the user folds or unfolds stays so, through a new list and a reload. */
  private remember(fold: HTMLDetailsElement, name: string, open: boolean): void {
    fold.open = this.folds.get(name) ?? open;
    fold.ontoggle = () => {
      // On a phone the list closes by itself, which isn't the user's wish for a larger window.
      if (fold.id === "tasks" && small().matches) return;
      if (!fold.isConnected || fold.open === (this.folds.get(name) ?? open)) return;
      this.folds.set(name, fold.open);
      saveFolds(this.folds);
    };
  }

  private rowOf(task: string): HTMLElement | null {
    return get("task-list").querySelector(`[data-task="${CSS.escape(task)}"]`);
  }

  /** The row, or what it is folded away under: a row that isn't shown can't have the focus. */
  private placeOf(task: string): HTMLElement | null {
    let place = this.rowOf(task);
    for (let up = place?.parentElement; up; up = up.parentElement)
      if (up.matches("details:not([open])")) place = up.querySelector("summary");
    return place;
  }

  private isListed(id: string): boolean {
    return this.call.tasks.some((task) => task.id === id);
  }

  /** Tasks the session has taken off the list while there is a text of the user about them that is
   *  half written or was not taken. */
  private leftWithText(tasks: Task[]): string[] {
    if (this.call.phase !== "in" || !this.call.tasksKnown) return [];
    const listed = new Set(tasks.map(({ id }) => id));
    const open = [...this.answers].filter(([, one]) => one.failed || one.text.trim());
    const ids = open.map(([place]) => taskOf(place));
    return [...new Set(ids)].filter((id) => !listed.has(id));
  }

  private row(task: Row): HTMLElement {
    // One that isn't listed any more has no state.
    const [sign, word] = task.state ? markOf(task) : ["", ""];
    const mark = make("span", { class: "mark", text: sign });
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", word);
    mark.title = word;
    mark.classList.toggle("by-user", isByUser(task));
    const button = make("button", { type: "button" }, mark, make("span", { text: task.title }));
    button.dataset.task = task.id;
    button.dataset.state = task.state ? shownState(task) : "";
    if (task.priority !== undefined) {
      button.append(make("span", { class: "priority", text: `P${task.priority}` }));
    }
    const badge = this.badge(task);
    if (badge) button.append(make("span", { class: "not-sent", text: badge }));
    if (this.waits(task)) button.append(make("span", { class: "needs", text: "waits for you" }));
    else if (task.needs?.length)
      button.append(make("span", { class: "answered", text: "answered" }));
    button.onclick = () => this.show(task.id);
    if (!task.blockedBy?.length) return make("li", {}, button);
    // A link can't be inside a button. Beside the links the line still opens this task.
    const blocked = make("div", { class: "blocked" }, ...this.blockedBy(task.blockedBy, false));
    blocked.onclick = (event) => {
      if (!(event.target as Element).closest("a")) this.show(task.id);
    };
    return make("li", { class: "with-links" }, button, blocked);
  }

  private badge({ id, state }: Row): string {
    const texts = [...this.answers].filter(([place]) => taskOf(place) === id).map(([, one]) => one);
    const failed = texts.filter((one) => one.failed);
    if (failed.length) return failed.every((one) => one.unsure) ? "not confirmed" : "not sent";
    // A finished task would be folded away with it, and one that isn't listed would be gone.
    return (state === "done" || !this.isListed(id)) && texts.some((one) => one.text.trim())
      ? "half written"
      : "";
  }

  private waits(task: Pick<Task, "id" | "needs">): boolean {
    return (task.needs ?? []).some((need) => !this.answered.has(key(task.id, need.id)));
  }

  private forgetSettled(tasks: Task[]): void {
    const open = new Set(tasks.flatMap(({ id, needs }) => (needs ?? []).map((n) => key(id, n.id))));
    for (const one of this.answered.keys()) if (!open.has(one)) this.answered.delete(one);
    saveAnswered(this.answered);
  }

  /** A number always leads to its task, unless that isn't in the list. */
  private blockedBy(ids: string[], titles: boolean): (Node | string)[] {
    const parts = ids.flatMap((id) => {
      const title = this.titleOf(id);
      if (!this.isListed(id)) return [", ", `task #${id}`];
      const link = make("a", { text: `task #${id}` });
      link.href = linkToTask(id);
      link.title = title;
      link.dataset.toTask = id;
      return [", ", link, ...(titles ? [` ${title}`] : [])];
    });
    return ["blocked by ", ...parts.slice(1)];
  }

  /** A text for a point that is gone would be seen nowhere: it goes to the message field. */
  private gatherTexts(id: string): void {
    const task = this.call.tasks.find((one) => one.id === id);
    const points = new Set(["", ...(task?.needs ?? []).map((need) => need.id)]);
    for (const [place, one] of this.answers) {
      const [of, need] = JSON.parse(place) as [string, string];
      if (of !== id || points.has(need) || !(one.text.trim() || one.failed)) continue;
      const comment = this.answer("", id);
      if (one.text.trim()) comment.text = withReturned(one.text, comment.text);
      if (one.failed) Object.assign(comment, { ...one, text: comment.text });
      this.answers.delete(place);
    }
    this.keep();
  }

  /** Without the list every text would seem left over. */
  private gather(): void {
    this.gathered = this.call.tasksKnown;
    if (this.gathered) this.gatherTexts(this.open);
  }

  show(id: string, link?: () => HTMLElement | undefined): void {
    const another = !this.window.open || this.open !== id;
    this.open = id;
    this.seen = false;
    this.link = link;
    this.gather();
    this.shownKey = "";
    this.drawWindow();
    this.comment.text = this.answer("").text;
    this.drawSent();
    if (!this.window.open) this.window.showModal();
    // The link that led here from another task is gone, and the focus with it.
    else if (another) this.window.querySelector<HTMLElement>(".content")!.focus();
    // The browser remembers where the last task was scrolled to, and while it's hidden nothing moves.
    if (another)
      for (const part of this.window.querySelectorAll("h2, .content")) part.scrollTop = 0;
    this.onOpened(id);
  }

  private answer(need: string, task = this.open): Answer {
    const place = key(task, need);
    let one = this.answers.get(place);
    if (!one) this.answers.set(place, (one = { text: "", sent: "" }));
    return one;
  }

  private write(need: string, text: string): void {
    const one = this.answer(need);
    one.text = text;
    if (!text.trim() && (one.failed || !this.isListed(this.open))) {
      one.failed = false; // The user doesn't want it any more.
      this.draw();
    }
    this.keep();
  }

  private keep(): void {
    saveTaskTexts([...this.answers].filter(([, one]) => one.text || one.sent));
  }

  private drawWindow(): void {
    const task = this.call.tasks.find((one) => one.id === this.open);
    // About a task nobody knows there is nothing to say, unless a text of the user was left over.
    const { text, sent, failed } = this.answer("");
    get("task-comment").hidden = !task && !this.seen && !(text || sent || failed);
    if (!task) {
      if (!this.seen) {
        setText(get("task-title"), `Task #${this.open}`);
        get("task-text").replaceChildren();
      }
      setText(get("task-state"), this.notThere());
      get("task-needs").replaceChildren();
      this.shownKey = "";
      return;
    }
    this.seen = true;
    // What blocks it may come into the list, leave it or get another title.
    const others = task.blockedBy?.map((id) => this.isListed(id) && this.titleOf(id));
    const shown = JSON.stringify([task, others]);
    if (shown === this.shownKey) return;
    this.shownKey = shown;
    setText(get("task-title"), task.title);
    const facts: string[] = [markOf(task)[1]];
    if (task.priority !== undefined) facts.push(`priority ${task.priority}`);
    if (task.session) facts.push(task.session);
    const blocked = task.blockedBy?.length ? [" · ", ...this.blockedBy(task.blockedBy, true)] : [];
    get("task-state").replaceChildren(facts.join(" · "), ...blocked);
    get("task-text").replaceChildren(markdown(task.text ?? ""));
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.need;
    const needs = get("task-needs");
    this.boxes.clear();
    needs.replaceChildren(...(task.needs ?? []).map((need) => this.need(need)));
    if (focused) needs.querySelector<HTMLElement>(`[data-need="${CSS.escape(focused)}"]`)?.focus();
    this.drawSent();
  }

  private notThere(): string {
    const { tasksKnown, tasksOlder, tasksLeftOut } = this.call;
    const { text, failed } = this.answer("");
    if (this.seen || text || failed) return TASK.gone;
    if (!tasksKnown) return TASK.noList;
    return tasksOlder + tasksLeftOut > 0 ? TASK.leftOut : TASK.unknown;
  }

  private need(need: Need): HTMLElement {
    const box = make("fieldset", {}, make("legend", { text: need.text }));
    if (need.kind === "yes-no") {
      const field = make("textarea");
      field.rows = 2;
      field.value = this.answer(need.id).text;
      field.dataset.need = need.id;
      field.oninput = () => this.write(need.id, field.value);
      for (const answer of ["yes", "no"] as const) {
        const button = make("button", { type: "button", text: answer === "yes" ? "Yes" : "No" });
        button.dataset.answer = answer;
        button.onclick = () => this.send(need.id, answer, field.value.trim());
        const row = make("div", { class: "choice" }, button);
        if (need[answer]) row.append(make("span", { text: need[answer] }));
        box.append(row);
      }
      box.append(make("label", { text: "Add something " }, field));
    } else {
      const field = new MessageBox({
        label: "Your answer",
        send: (text) => this.send(need.id, undefined, text),
        changed: (text) => this.write(need.id, text),
      });
      field.field.dataset.need = need.id;
      field.text = this.answer(need.id).text;
      this.boxes.set(need.id, field);
      box.append(field.element);
    }
    const answered = make("p", { class: "answered" });
    answered.dataset.answered = need.id;
    box.append(answered);
    const sent = make("p", { class: "sent" });
    sent.setAttribute("role", "status");
    sent.dataset.sent = need.id;
    box.append(sent);
    return box;
  }

  private send(need: string, answer: string | undefined, text: string): void {
    const one = this.answer(need);
    one.text = "";
    one.failed = false;
    one.sent = `${named(answer)}: sending…`;
    this.fill(need, "");
    this.call.comment({
      task: this.open,
      ...(need ? { need } : {}),
      ...(answer ? { answer } : {}),
      ...(text || !answer ? { text } : {}),
    });
    this.keep();
    this.draw();
    this.drawSent();
  }

  /** How it went, also for what was sent before a reload. */
  private settled({ task, need = "", answer, text = "" }: Comment, result: Frame | Error): void {
    const one = this.answer(need, task);
    if (result instanceof Error) {
      one.failed = true;
      one.unsure = isUnsure(result);
      one.sent = `${named(answer)}: ${notTaken(result)}`;
      if (text.trim()) one.text = this.returnedTo(key(task, need)).add(text, one.text);
      if (this.open === task) this.fill(need, one.text);
    } else {
      if (need) {
        this.answered.set(key(task, need), answer ? yesOrNo(answer) : text);
        saveAnswered(this.answered);
      }
      const how = result.waiting ? "kept until the session is back" : "sent";
      one.sent = `${named(answer)}: ${how}.`;
    }
    this.keep();
    this.draw();
    this.drawSent();
  }

  private returnedTo(place: string): Returned {
    const returned = this.returned.get(place) ?? new Returned();
    this.returned.set(place, returned);
    return returned;
  }

  private fill(need: string, text: string): void {
    const box = need ? this.boxes.get(need) : this.comment;
    if (box) return void (box.text = text);
    const place = `textarea[data-need="${CSS.escape(need)}"]`;
    const field = this.window.querySelector<HTMLTextAreaElement>(place);
    if (field) field.value = text;
  }

  private drawSent(): void {
    if (!this.open) return;
    setText(get("task-comment").querySelector<HTMLElement>(".sent")!, this.answer("").sent);
    for (const element of get("task-needs").querySelectorAll<HTMLElement>("[data-sent]")) {
      setText(element, this.answer(element.dataset.sent!).sent);
    }
    for (const element of get("task-needs").querySelectorAll<HTMLElement>("[data-answered]")) {
      const answer = this.answered.get(key(this.open, element.dataset.answered!));
      setText(element, answer === undefined ? "" : `Answered: ${answer}`);
    }
  }
}

/** One number for the user. What can't be read may be an open task, so that is said as well. */
function notShown(older: number, unreadable: number): string {
  if (!older) return `${unreadable} more can't be shown.`;
  if (!unreadable) return `Not shown: ${older} older finished.`;
  return `Not shown: ${older + unreadable}, ${unreadable} of them can't be read.`;
}

const yesOrNo = (answer: string) => (answer === "yes" ? "Yes" : "No");
const named = (answer?: string) => (answer ? `“${yesOrNo(answer)}”` : "Your text");
