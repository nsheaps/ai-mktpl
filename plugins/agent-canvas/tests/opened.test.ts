import { expect, test } from "bun:test";
import { openedView } from "../live/opened.ts";
import { toReview } from "../live/review.ts";

const items = [
  { id: "3", text: "The pond", sub: ["🔨 Edge", "Next: *water*"], about: "## Why\nFrost" },
  { id: "7", text: "The fence", sub: ["Next: paint"] },
];
const list = toReview({
  title: "The garden",
  kind: "progress",
  who: "me",
  cols: [{ h: "", items }],
});

test("a number opens by its own number, not by its place", () => {
  const seven = openedView(list, "7")!;
  expect(seven).toMatchObject({
    title: "7 · The fence",
    kind: "one",
    left: "The garden",
    who: "me",
  });
  expect(seven.columns[0]!.entries.map((one) => one.text)).toEqual(["Next: paint"]);
  for (const none of ["1", "2", "", "pond"]) expect(openedView(list, none)).toBeUndefined();
  // Goes through the same check as everything else, unchanged.
  expect(toReview(seven)).toEqual(seven);
  expect(openedView(list, "3")!.columns[0]!.text).toBe("## Why\nFrost");
});

test("another view, or the list to come back to, closes it", () => {
  expect(openedView({ ...list, kind: "columns" }, "7")).toBeUndefined();
  expect(openedView(toReview({ ...list, menu: { title: "M", items: [] } }), "7")).toBeUndefined();
});
