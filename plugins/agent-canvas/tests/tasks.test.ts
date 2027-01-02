import { afterEach, expect, test } from "bun:test";
import type { Board } from "../src/messages.ts";
import { boardFrom, folderOf, follow, titlesOnFirst } from "../src/tasks.ts";
import { EXAMPLE, Folder, type MadeUp } from "./made-up.ts";

const values = (tasks = EXAMPLE) =>
  Object.entries(tasks).map(([id, task]) => ({ id, description: "Never shown", ...task }));
const numbers = (board: Pick<Board, "tasks">, state: string) =>
  board.tasks.filter((task) => task.state === state).map(({ number }) => number);

let folder: Folder | undefined;
afterEach(async () => {
  await folder?.remove();
  folder = undefined;
});

test("in progress, blocked, next and done, in this order", () => {
  const board = boardFrom(values());
  expect([...new Set(board.tasks.map(({ state }) => state))]).toEqual([
    "in-progress",
    "blocked",
    "next",
    "done",
  ]);
  expect(numbers(board, "in-progress")).toEqual([12, 14, 15]);
  expect(numbers(board, "blocked")).toEqual([16, 18]);
  expect(numbers(board, "next")).toEqual([19, 20, 21, 22]);
  expect(numbers(board, "done")).toEqual([7, 4, 3]);
  expect(board.counts).toEqual({ "in-progress": 3, blocked: 2, next: 4, done: 3 });
});

test("only number, title and state leave the Mac", () => {
  for (const task of boardFrom(values()).tasks)
    expect(Object.keys(task).sort()).toEqual(["number", "state", "title"]);
  expect(JSON.stringify(boardFrom(values()))).not.toContain("Never shown");
});

test("an email address in a title is never shown", () => {
  const text = JSON.stringify(boardFrom(values()));
  expect(text).not.toContain("example.com");
  expect(text).toContain("Write to (email address) about the spare key");
});

test("a task is no longer blocked once what it waits for is done", () => {
  const tasks = { ...EXAMPLE, 12: { ...EXAMPLE[12]!, status: "completed" } };
  expect(numbers(boardFrom(values(tasks)), "blocked")).toEqual([18]);
});

test("what is left out isn't there and isn't counted, but still blocks", () => {
  const board = boardFrom(values(), [12, 3]);
  expect(board.tasks.some(({ number }) => number === 12 || number === 3)).toBe(false);
  expect(board.counts).toEqual({ "in-progress": 2, blocked: 2, next: 4, done: 2 });
});

test("a long list stays small enough for a Cast message, and the counts are whole", () => {
  const many = Object.fromEntries(
    Array.from({ length: 900 }, (_, i) => {
      const status = ["in_progress", "pending", "completed"][i % 3]!;
      const blockedBy = i % 2 ? [] : ["1"];
      return [i + 1, { subject: "字".repeat(300), status, blockedBy }];
    }),
  );
  const board = boardFrom(values(many));
  expect(Buffer.byteLength(JSON.stringify(board))).toBeLessThan(60_000);
  expect(Object.values(board.counts).reduce((a, b) => a + b)).toBe(900);
});

test("what isn't a task is passed over", () => {
  const wrong = [undefined, null, 3, {}, { id: "../x", subject: "a", status: "pending" }];
  expect(boardFrom(wrong).tasks).toEqual([]);
});

test("a session's id can't lead out of the folder", () => {
  expect(() => folderOf("../../x")).toThrow();
  expect(folderOf("0000-example")).toEndWith("/.claude/tasks/0000-example");
});

test("a link in a title is never shown", () => {
  const tasks = { 5: { subject: "#5: Read https://example.com/?code=x again", status: "pending" } };
  expect(boardFrom(values(tasks)).tasks[0]!.title).toBe("Read (link) again");
});

test.each([
  ["Read example.com/x?code=y again", "Read (link) again"],
  ["Read example.com?code=y again", "Read (link) again"],
  ["Is this README.md?", "Is this README.md?"],
  ["Write to anna@example.com?", "Write to (email address)"],
  ["Write to anna@example.com/ now", "Write to (email address) now"],
])("%s", (subject, title) => {
  expect(boardFrom(values({ 5: { subject, status: "pending" } })).tasks[0]!.title).toBe(title);
});

test("a task that a long list left out at first keeps its title when it moves up", () => {
  const task = { status: "pending", blockedBy: [] };
  const many: Record<number, MadeUp> = {};
  for (let id = 1; id <= 31; id++) many[id] = { ...task, subject: `Example ${id}` };
  const known = titlesOnFirst(values(many), []);
  expect(boardFrom(values(many), [], known).tasks.map(({ number }) => number)).not.toContain(31);
  many[1] = { ...many[1]!, status: "in_progress" };
  const titles = new Map(
    boardFrom(values(many), [], known).tasks.map(({ number, title }) => [number, title]),
  );
  expect(titles.get(31)).toBe("(title not shown)");
  expect(titles.get(1)).toBe("Example 1");
  expect(titles.get(30)).toBe("Example 30");
});

test("a list that isn't there is said without its name", async () => {
  const gone = follow("/nowhere/0000-example", { without: [], titlesOfNew: false }, () => {});
  await expect(gone).rejects.toThrow("There is no task list for that session.");
});

const PRIVATE = { subject: "Something private", status: "pending" };

for (const titlesOfNew of [false, true])
  test(`titles that are new or changed are ${titlesOfNew ? "shown when asked for" : "not shown"}`, async () => {
    folder = await Folder.make();
    let last: Pick<Board, "tasks" | "counts"> | undefined;
    const end = await follow(folder.path, { without: [], titlesOfNew }, (board) => (last = board));
    await folder.set(30, PRIVATE);
    await folder.set(19, PRIVATE);
    await folder.set(20, { ...EXAMPLE[20]!, status: "in_progress" }); // Its title is the same.
    for (let tries = 0; tries < 100 && last!.counts["in-progress"] < 4; tries++)
      await Bun.sleep(50);
    end();
    const title = (number: number) => last!.tasks.find((one) => one.number === number)!.title;
    expect(title(20)).toBe("Check brakes, lights and tyres of both bicycles");
    expect(title(30)).toBe(titlesOfNew ? "Something private" : "(title not shown)");
    expect(title(19)).toBe(titlesOfNew ? "Something private" : "(title not shown)");
  });

test("a change comes by itself, and only if it can be seen", async () => {
  folder = await Folder.make();
  const boards: Pick<Board, "tasks">[] = [];
  let next = Promise.withResolvers<void>();
  const end = await follow(folder.path, { without: [], titlesOfNew: false }, (board) => {
    boards.push(board);
    next.resolve();
  });
  await next.promise;
  await folder.set(19, { ...EXAMPLE[19]! });
  await Bun.sleep(400);
  expect(boards).toHaveLength(1);
  next = Promise.withResolvers();
  await folder.set(19, { ...EXAMPLE[19]!, status: "in_progress" });
  await next.promise;
  end();
  expect(numbers(boards[1]!, "in-progress")).toEqual([12, 14, 15, 19]);
});
