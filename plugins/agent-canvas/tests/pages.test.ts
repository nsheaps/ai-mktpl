import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLink } from "../agent-comms/link/browser/index";
import { startBroker } from "../agent-comms/link/test/broker";
import { WatchedConnection } from "../agent-comms/link/test/trail";
import { start } from "../live/live.ts";
import { isOther, pageOf } from "../live/pages.ts";
import { toReview } from "../live/review.ts";
import { RunningFile } from "../src/running.ts";
import { type Body, fromHash, open, publicKey } from "../live/signed.ts";

Object.assign(globalThis, { RTCPeerConnection: WatchedConnection });

const review = (title: string, who = "") => toReview({ title, who, state: "working" });

test("a chosen page keeps the name, and what is gone leads back to what the agent shows", () => {
  const main = review("The garden", "example");
  const others = [
    { name: "shed", review: review("The shed", "nobody") },
    { name: "pond", review: review("The pond") },
  ];
  const { review: shown, tabs, here } = pageOf(main, others, "shed");
  expect([shown.title, shown.who, here]).toEqual(["The shed", "example", "shed"]);
  expect(tabs).toEqual([
    { name: "", title: "The garden", here: false },
    { name: "shed", title: "The shed", here: true },
    { name: "pond", title: "The pond", here: false },
  ]);
  expect(pageOf(main, others.slice(1), "shed")).toMatchObject({ review: main, here: "" });
  expect(pageOf(main, [], "").tabs).toEqual([]);
  expect([others[0], null, { name: "" }, { name: "x" }].map(isOther)).toEqual([
    true,
    false,
    false,
    false,
  ]);
});

test("the other pages come before the view, signed, and only when they have changed", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-pages-"));
  const broker = startBroker();
  const ending = new AbortController();
  const [data, shed] = [join(folder, "data.json"), join(folder, "shed.json")];
  await writeFile(data, JSON.stringify({ title: "The garden" }));
  await writeFile(shed, JSON.stringify({ title: "The shed" }));
  const said: string[] = [];
  const until = async (what: () => boolean) => {
    for (const end = Date.now() + 10_000; !what() && Date.now() < end;) await Bun.sleep(20);
    expect(what()).toBe(true);
  };
  const ways = { brokers: [broker.url], stun: [] };
  const running = start(
    {
      ...{ page: "http://127.0.0.1/", command: ["/bin/cat", data], everyMs: 20, folder, ways },
      also: { shed: ["/bin/cat", shed], broken: ["/usr/bin/false"] },
    },
    (text) => void said.push(text),
    ending.signal,
  );
  const link = createLink({ page: "pg-1", ...ways });
  try {
    await until(() => said.some((one) => one.startsWith("showing")));
    const { code, key } = fromHash(
      (await readFile(join(folder, "link.txt"), "utf8")).split("#")[1]!,
    )!;
    const check = await publicKey(key);
    const nonce = "0".repeat(32);
    const got: Body[] = [];
    let turn = Promise.resolve();
    link.on("frame", (frame) => {
      turn = turn.then(async () => {
        const body = await open(check, nonce, got.at(-1)?.n ?? 0, frame);
        if (body) got.push(body);
      });
    });
    link.on("state", (state) => {
      if (state === "connected") link.send({ v: 1, type: "live.hello", nonce });
    });
    await link.connect(code);
    const titles = () =>
      got.flatMap((one) =>
        one.type === "pages" ? one.pages.map((page) => page.review.title) : [],
      );
    await until(() => titles().includes("The shed") && got.at(-1)?.type === "show");
    const count = got.length;
    await Bun.sleep(500);
    expect(got).toHaveLength(count);
    await writeFile(shed, JSON.stringify({ title: "The new shed" }));
    await until(() => titles().includes("The new shed") && got.at(-1)?.type === "show");
    expect(got.slice(count).map((one) => one.type)).toEqual(["pages", "show"]);
    // By name: at once, for every page, and what the agent shows goes on being sent, so that a tap leads back.
    const file = new RunningFile(folder);
    const last = () => got.findLast((one) => one.type === "pages");
    const shown = () => got.findLast((one) => one.type === "show")?.review.title;
    expect(await file.tell("show shed")).toBe("The page is shown.");
    await until(() => last()?.call?.name === "shed" && got.at(-1)?.type === "show");
    const { id } = last()!.call!;
    expect([shown(), last()!.pages.length]).toEqual(["The garden", 1]);
    await file.tell("close");
    await until(() => last()?.call?.name === "" && got.at(-1)?.type === "show");
    expect(last()!.call!.id).toBeGreaterThan(id);
    expect(shown()).toBe("The garden");
    expect(await file.tell("show broken")).toStartWith("The page isn't there yet.");
    // Said once, not every time.
    expect(said.filter((one) => one.startsWith("problem"))).toEqual([
      "problem: the page broken: the command failed",
    ]);
  } finally {
    await link.close();
    ending.abort();
    await running;
    broker.stop();
    await rm(folder, { recursive: true });
  }
}, 30_000);
