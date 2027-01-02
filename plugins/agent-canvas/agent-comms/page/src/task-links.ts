// A session's message can lead to a task: `[#187](task:187)`. The link is only one while that
// task is in the list, otherwise it is plain text. Nothing is guessed from a bare "#187".
// The other kind is the page's address with `#task=187` (view-address.ts): that is always a link.
import type { Call } from "./call.ts";
import type { Entry, Task } from "./frames.ts";

/** `?adding`: something is still being added to the task. It opens like the others. */
const TASK = /^task:(\d{1,9})(?:\?adding)?$/;

export const taskIn = (target: string): string | undefined => TASK.exec(target)?.[1];

/** The task with this number of the session that wrote the message, while that is in the call. */
function taskFor(call: Call, { who }: Entry, id: string): Task | undefined {
  // A later session can have the same name, and its numbers begin at 1 again: the id tells.
  const writer = call.state?.people.find((one) => one.kind === "agent" && one.id === who.id);
  // The window goes by the number alone and opens the first one.
  const task = call.tasks.find((one) => one.id === id);
  if (!writer || !task?.session) return writer && task;
  // The session may have another name by now.
  return [who.name, writer.name].includes(task.session) ? task : undefined;
}

const linksIn = (message: Element) => message.querySelectorAll<HTMLElement>("[data-to-task]");

const isAddress = (link: Element) => link.localName === "a";

/** The link to a task that this event presses. With a key held, an address opens in a new tab. */
export function pressed(event: Event): HTMLElement | null {
  const { ctrlKey, metaKey, shiftKey, altKey } = event as MouseEvent | KeyboardEvent;
  const link = (event.target as Element).closest<HTMLElement>("[data-to-task]:is([role=link], a)");
  return link && isAddress(link) && (ctrlKey || metaKey || shiftKey || altKey) ? null : link;
}

/** Makes links of the numbers that are in the list now, and text of the others. */
export function drawTaskLinks(call: Call, entry: Entry, message: Element): void {
  for (const link of linksIn(message)) {
    if (isAddress(link)) continue;
    const known = call.inCall && !!taskFor(call, entry, link.dataset.toTask!);
    if (known === link.hasAttribute("role")) continue;
    if (known) {
      link.setAttribute("role", "link");
      link.tabIndex = 0;
    } else {
      link.removeAttribute("role");
      link.removeAttribute("tabindex");
    }
  }
}

/** `open` gets the task's number, and how to find the link again: the message may be drawn anew
 *  while the task's window is open. */
export function openByPress(
  entries: HTMLElement,
  open: (id: string, link: () => HTMLElement | undefined) => void,
): void {
  const press = (event: Event) => {
    const link = pressed(event);
    if (!link) return;
    event.preventDefault();
    const { id } = link.closest<HTMLElement>("[data-id]")!.dataset;
    const place = [...linksIn(link.closest("[data-id]")!)].indexOf(link);
    open(link.dataset.toTask!, () => {
      const message = entries.querySelector(`[data-id="${CSS.escape(id!)}"]`);
      const again = message && linksIn(message)[place];
      return again && (isAddress(again) || again.hasAttribute("role")) ? again : undefined;
    });
  };
  entries.addEventListener("click", press);
  entries.addEventListener("keydown", (event) => event.key === "Enter" && press(event));
}
