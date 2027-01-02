// What the page shows, in its address: a list of name=value behind the "#", such as `#task=123`
// What isn't known there is ignored, so later views and values fit in. A link to a view never
// carries the call's code. While the user is in the call, the open task is only in the history's
// state and not in the address: a copied address must not say both.

const ID = /^[\w.-]{1,64}$/;

/** Older links have the code alone behind the "#", so a bare word there is no view. */
export function taskInHash(hash: string): string {
  const id = new URLSearchParams(hash.slice(1)).get("task") ?? "";
  return ID.test(id) ? id : "";
}

export const pathOf = ({ origin, pathname }: URL | Location) =>
  origin + pathname.replace(/\/index\.html$/, "/");

/** Which task a link leads to, if it is one to this page. Otherwise empty. */
export function taskOfLink(target: string, page: URL | Location = location): string {
  if (!target.includes("task=") || !URL.canParse(target)) return "";
  const link = new URL(target);
  return pathOf(link) === pathOf(page) ? taskInHash(link.hash) : "";
}

/** Without the code, even if the link in the message had one. */
export const linkToTask = (id: string, page: URL | Location = location) =>
  `${pathOf(page)}#task=${id}`;

/** The page's own mark in the history. It stays through a reload and isn't in a link. */
const OWN = "own-code";
const isOwn = (state: unknown): state is string =>
  typeof state === "string" && (state === OWN || state.startsWith(OWN + " "));
export const isOwnAddress = () => isOwn(history.state);
/** The task whose window this step in the history stands for. */
const taskInState = () => (isOwn(history.state) ? history.state.slice(OWN.length + 1) : "");

/** On the way back by the page itself, not by the user. */
let going = false;
function goBack(): void {
  if (going) return;
  going = true;
  addEventListener("popstate", () => (going = false), { once: true });
  history.back();
}

/** The code is in the address while the user is in the call. */
export function showCode(code: string): void {
  const address = new URL(location.href);
  address.hash = "";
  address.searchParams.delete("name");
  if (code) address.searchParams.set("code", code);
  else address.searchParams.delete("code");
  const task = taskInState();
  history.replaceState(code ? (task ? `${OWN} ${task}` : OWN) : null, "", address);
  if (code || !task) return;
  // The step before the open task has the code in its address as well.
  addEventListener("popstate", () => showCode(""), { once: true });
  goBack();
}

/** In the form the task of a link stays in the address, also through a reload. Empty: no more. */
export function showTask(id: string): void {
  const address = new URL(location.href);
  address.hash = id && `task=${id}`;
  history.replaceState(history.state, "", address);
}

type Window = { readonly shown: string; show(id: string): void; close(): void };

/** An open task is a step of its own in the history, so that "back" closes it. */
export class TaskSteps {
  constructor(private window: Window) {}

  opened(id: string): void {
    if (going || taskInState() === id) return; // On the way back, `moved` makes the step.
    const state = `${OWN} ${id}`;
    if (taskInState()) history.replaceState(state, "");
    else history.pushState(state, "");
  }

  closed(): void {
    if (taskInState()) goBack();
  }

  /** The user, or `closed`, has gone to another step. */
  moved(): void {
    const { shown } = this.window;
    if (going) {
      going = false;
      if (shown) this.opened(shown);
      return;
    }
    const id = taskInState();
    if (!id) this.window.close();
    else if (id !== shown) this.window.show(id);
  }

  /** A link to a task has been followed during the call: that is a step already. */
  followed(id: string): void {
    history.replaceState(`${OWN} ${id}`, "");
    this.window.show(id);
  }
}
