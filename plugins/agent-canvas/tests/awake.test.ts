import { expect, test } from "bun:test";
import { keepAwake } from "../live/awake.ts";

/** A page and a browser as far as this needs them. */
function standIn(allowed = true) {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const all = { page, allowed, asked: 0, failed: 0, locks: [] as EventTarget[] };
  const request = async () => {
    all.asked++;
    if (!all.allowed) throw new DOMException("", "NotAllowedError");
    all.locks.push(new EventTarget());
    return all.locks.at(-1)!;
  };
  const begin = (screen: unknown = { request }) =>
    keepAwake(() => void all.failed++, page as never, screen as never, 5);
  /** As a browser does it: whoever is hidden loses it. */
  const look = async (visibilityState: "visible" | "hidden") => {
    page.visibilityState = visibilityState;
    if (visibilityState === "hidden") all.locks.at(-1)?.dispatchEvent(new Event("release"));
    page.dispatchEvent(new Event("visibilitychange"));
    await Bun.sleep(20);
  };
  return Object.assign(all, { begin, look });
}

test("asks once, and again only when the page can be seen again", async () => {
  const one = standIn();
  one.begin();
  await Bun.sleep(20);
  one.page.dispatchEvent(new Event("pointerup"));
  await Bun.sleep(20);
  expect([one.asked, one.failed]).toEqual([1, 0]);
  await one.look("hidden");
  one.page.dispatchEvent(new Event("keyup"));
  await Bun.sleep(20);
  expect(one.asked).toBe(1);
  await one.look("visible");
  expect([one.asked, one.failed]).toEqual([2, 0]);
});

test("asks again when the browser takes it back in between", async () => {
  const one = standIn();
  one.begin();
  await Bun.sleep(20);
  one.locks[0]!.dispatchEvent(new Event("release"));
  await Bun.sleep(20);
  expect(one.asked).toBe(2);
});

test("a refusal is said once, a tap tries again, and later it may be said again", async () => {
  const one = standIn(false);
  one.begin();
  await Bun.sleep(20);
  await one.look("visible");
  expect(one.asked).toBe(2);
  expect(one.failed).toBe(1);
  one.allowed = true;
  one.page.dispatchEvent(new Event("pointerup"));
  await Bun.sleep(20);
  expect([one.locks.length, one.failed]).toEqual([1, 1]);
  one.allowed = false;
  await one.look("hidden");
  await one.look("visible");
  expect(one.failed).toBe(2);
});

test("a browser that doesn't have it says so, and nothing breaks", async () => {
  const one = standIn();
  one.begin(null);
  await Bun.sleep(20);
  expect([one.asked, one.failed]).toEqual([0, 1]);
});
