// What else there is to see, beside what the agent shows. The program sends all of it along, so whoever
// looks at a page switches there alone: other pages and the TV stay, and nobody is told.
import type { Review } from "./review.ts";

/** `name`: short and fixed, for the program and for a page that remembers it. */
export type Other = { name: string; review: Review };
/** What was asked for by name, for all pages at once. `id`: new each time, so that each one counts once. */
export type Call = { id: number; name: string };
export type Tab = { name: string; title: string; here: boolean };

export const isCall = (value: unknown): value is Call => {
  const { id, name } = (value ?? {}) as Partial<Call>;
  return Number.isSafeInteger(id) && typeof name === "string";
};

export const isOther = (value: unknown): value is Other => {
  const { name, review } = (value ?? {}) as Partial<Other>;
  return typeof name === "string" && name !== "" && typeof review === "object" && review !== null;
};

/** What is to be seen when `chosen` is open; "" is what the agent shows. */
export function pageOf(main: Review, others: Other[], chosen: string) {
  const other = others.find((one) => one.name === chosen);
  const { who, state, helpers } = main;
  const review: Review = other ? { ...other.review, who, state, helpers } : main;
  const all = [
    { name: "", title: main.title },
    ...others.map((one) => ({ name: one.name, title: one.review.title })),
  ];
  const here = other?.name ?? "";
  // With nothing to choose from, nothing needs to be there.
  const tabs: Tab[] = all.length > 1 ? all.map((one) => ({ ...one, here: one.name === here })) : [];
  return { review, tabs, here };
}
