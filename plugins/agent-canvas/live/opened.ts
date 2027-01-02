// One number of a compact list, opened by whoever looks at this page. Only this page shows it: other
// pages and the TV stay where they are, and the program only learns which number it was.
import type { Review } from "./review.ts";
import { ending } from "./running.ts";

/** Fixed numbers from the data, never the place in the list. Nothing else can be opened. */
export const isNumber = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,4}$/.test(value);

/** What stands under this number in the list that is shown. */
export function entryOf({ kind, menu, columns }: Review, number: string) {
  if (kind !== "progress" || menu || !isNumber(number)) return undefined;
  return columns.flatMap((one) => one.entries).find((one) => one.id === number);
}

/** Its own view, with the way back; undefined if it's no longer in what is shown. */
export function openedView(review: Review, number: string): Review | undefined {
  const one = entryOf(review, number);
  if (!one) return undefined;
  const entries = one.details.map((text) => ({
    ...{ id: "", icon: "", head: "", n: "", strong: "", text, about: "", since: "" },
    ...{ selected: false, open: false, details: [], detailsSince: [], detailsGo: [], subs: [] },
    ...{ href: "", note: "", detailsMore: [] },
  }));
  return {
    ...review,
    ...{ title: `${number} · ${[one.strong, one.text].filter(Boolean).join(" ")}`, sub: "" },
    ...{ kind: "one", steps: [], pictures: null, countdown: null, next: "" },
    columns: [{ title: "", entries, text: one.about }],
    left: review.title || "the list",
  };
}

/** Clicks, taps and keys in `view`. `open` gets a number, or "" for the way back. */
export function listenForNumbers(
  view: HTMLElement,
  isOpen: () => boolean,
  open: (number: string) => void,
): void {
  const { signal } = ending;
  const at = ({ target }: Event) => {
    const element = target instanceof Element ? target : undefined;
    return {
      other: element?.closest("a, button") != null, // Links and the full screen have a use of their own.
      number: element?.closest<HTMLElement>("[data-number]")?.dataset.number,
    };
  };
  view.addEventListener(
    "click",
    (event) => {
      const { other, number } = at(event);
      if (other || getSelection()?.toString()) return; // Somebody is marking text.
      if (isOpen()) open("");
      else if (number) open(number);
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      const { other, number } = at(event);
      const press = event.key === "Enter" || event.key === " ";
      if (
        isOpen()
          ? ["Escape", "Backspace"].includes(event.key) || (press && !other)
          : press && number
      ) {
        event.preventDefault();
        open(isOpen() ? "" : number!);
      }
    },
    { signal },
  );
}
