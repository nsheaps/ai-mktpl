import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { marksIn, preview } from "../src/preview.ts";
import { boardFrom, firstBoard } from "../src/tasks.ts";
import { EXAMPLE, Folder } from "./made-up.ts";

const NAMES = new Set(["alex", "sam"]);
const marks = (title: string) => marksIn(title, NAMES).map(({ kind, text }) => `${kind} ${text}`);

let folder: Folder | undefined;
afterEach(async () => {
  await folder?.remove();
  folder = undefined;
});

test("marks what looks like a name, a number or a code", () => {
  expect(marks("Call Robin about the key")).toEqual(["name Robin"]);
  expect(marks("Alex wants a spare key")).toEqual(["name Alex"]); // A known name begins it.
  expect(marks("Water Sam's plants")).toEqual(["name Sam's"]);
  expect(marks("Ring +00 (000) 555-0100 today")).toEqual(["number +00 (000) 555-0100"]);
  expect(marks("Door is 4711")).toEqual(["number 4711"]);
  expect(marks("Booking EX4MPL3 for the trip")).toEqual(["code EX4MPL3"]);
  expect(marks("Fetch Zoë's parcel")).toEqual(["name Zoë's"]);
});

test("leaves ordinary titles unmarked", () => {
  for (const title of [
    "Plan the room",
    "Fix the TV before Monday",
    "Review: Look at the 3 pages",
    "Try Agent Canvas in Chrome",
  ])
    expect(marks(title)).toEqual([]);
});

const values = (tasks: object) => Object.entries(tasks).map(([id, task]) => ({ id, ...task }));

test("gives just what would leave the Mac, in full", () => {
  const board = boardFrom(values(EXAMPLE), [12]);
  const text = preview(board, NAMES);
  for (const { number, title } of board.tasks) expect(text).toContain(`#${number} ${title}\n`);
  expect(text).not.toContain("#12 ");
  expect(text).not.toContain("example.com");
  expect(text).toContain("(email address)");
  expect(text).toContain(`${board.tasks.length} titles would be shown`);
  expect(text).toContain("read every title");
});

test("says how to leave out the marked ones, and what a long list holds back", () => {
  const status = "pending";
  const many = Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [i + 1, { subject: "Sweep the yard", status }]),
  );
  const text = preview(boardFrom(values({ ...many, 3: { subject: "Ask Robin", status } })), NAMES);
  expect(text).toContain("Next (first 30 of 40)");
  expect(text).toContain("#30 ");
  expect(text).not.toContain("#31 ");
  expect(text).toContain("--without 3\n");
  expect(preview(boardFrom([]), NAMES)).toBe("No task would be shown.");
});

test("reads a real folder, and a missing one isn't named", async () => {
  folder = await Folder.make(EXAMPLE);
  expect((await firstBoard(folder.path, [])).tasks).toEqual(boardFrom(values(EXAMPLE)).tasks);
  await expect(firstBoard("/nowhere/some-session", [])).rejects.toThrow(
    "There is no task list for that session.",
  );
});

test("the command takes only what belongs to it", async () => {
  const program = join(import.meta.dir, "../bin/agent-canvas");
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, program, "preview", ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    return [await child.exited, await new Response(child.stderr).text()] as const;
  };
  expect(await run("--tasks", "no-such-session-example")).toEqual([
    1,
    "There is no task list for that session.\n",
  ]);
  expect((await run("--tasks", "no-such-session-example", "--on", "Example TV"))[0]).toBe(2);
  expect((await run())[0]).toBe(2);
});
