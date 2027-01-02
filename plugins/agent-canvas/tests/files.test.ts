// Topics out of a folder, with made-up files in a folder of their own.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker } from "../agent-comms/link/test/broker";
import { TopicFiles } from "../live/files.ts";
import { start } from "../live/live.ts";
import { LiveRoom } from "../live/room.ts";
import type { Review } from "../live/review.ts";
import { RunningFile } from "../src/running.ts";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="green"/></svg>`;
const WEB = "https://example.com/pictures/";
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of cleanup.splice(0).reverse()) await one();
});

async function place() {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-topics-"));
  cleanup.push(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "show"));
  await writeFile(join(folder, "show/pond.svg"), SVG);
  const said: string[] = [];
  const topics = new TopicFiles(folder, (text) => void said.push(text), WEB);
  const put = (name: string, more: Record<string, string> = {}, body = "", show: string[] = []) => {
    const facts = { title: `"About ${name}"`, kind: "question", state: "open", ...more };
    const all = { since: '"2026-05-04 10:00"', ask: '"Which one?"', milestone: "3", ...facts };
    const lines = Object.entries(all).map(([key, value]) => `${key}: ${value}`);
    if (show.length > 0) lines.push("show:", ...show.map((one) => `  - ${one}`));
    return writeFile(join(folder, `${name}.md`), `---\n${lines.join("\n")}\n---\n${body}`);
  };
  const one = async (id: string) => (await topics.read()).find((topic) => topic.id === id);
  return { folder, said, topics, put, one };
}

test("facts, text, steps; the title, the question and the answer aren't repeated", async () => {
  const { said, put, one } = await place();
  await put(
    "pond",
    {
      title: '"The \\"deep\\" pond: #1"     # can be understood by itself',
      ...{ kind: "look       # look or question", crop: "true" },
    },
    [
      ...["", "# The pond", "", "Which one?", "", "It's **cold** in `winter`.", "- One metre"],
      ...["- [x] Me: Draw it", "- [ ] You: Measure `it`", "## Later", "More.", ""],
      ...["## Answer", "Two metres, please.", "- [ ] You: Not this one"],
    ].join("\n"),
  );
  expect(await one("pond")).toEqual({
    ...{ id: "pond", title: 'The "deep" pond: #1', kind: "look", since: "2026-05-04 10:00" },
    ...{ state: "open", question: "Which one?", pictures: [], crop: true, view: "" },
    text: "It's **cold** in `winter`.\n- One metre\n## Later\nMore.",
    steps: [
      { who: "agent", text: "Draw it", state: "done" },
      { who: "you", text: "Measure `it`", state: "open" },
    ],
  });
  expect(said).toEqual([]);
});

test("in a block of code nothing has a meaning of its own", async () => {
  const { put, one } = await place();
  const block = "```bash\n# Not a title\n- [ ] You: Not a step\nWhich one?\n```";
  await put("pond", {}, `# The pond\n\n${block}\n\nMore.\n\n## Answer\n\nYes.\n`);
  expect(await one("pond")).toMatchObject({ text: `${block}\n\nMore.`, steps: [] });
});

test("the user's answer is never shown, however a block of code above it looks", async () => {
  const { put, one } = await place();
  const above = {
    ...{ inline: "```one line```", open: "```bash\nls", long: "````\nx\n```" },
    ...{ titled: "```js title\nx\n```", twice: "```\nx" },
  };
  for (const [name, text] of Object.entries(above)) {
    const answer = "## Answer\n\nPRIVATE\n\n```\nPRIVATE\n```";
    await put(name, {}, `${text}\n\n- [ ] You: Measure it\n\n${answer}\n`);
    expect(await one(name)).toMatchObject({ text, steps: [{ text: "Measure it" }] });
  }
});

test("a link loses its code and nothing else", async () => {
  const { put, one } = await place();
  const cases = {
    "[a](https://example.com/1#code-2), and b": "[a](https://example.com/1), and b",
    "[a](https://example.com/s?q=code) (https://example.com/#code).":
      "[a](https://example.com/s) (https://example.com/).",
    "`https://example.com/#code` and **https://example.com/?code**":
      "`https://example.com/` and **https://example.com/**",
    "[a](https://example.com/a),[b](https://example.com/b#code)":
      "[a](https://example.com/a),[b](https://example.com/b)",
    "https://example.com/x_(y)?a[]=1&b='c'&key=code end": "https://example.com/x_(y) end",
    [`https://me:${"code"}@example.com/a <https://example.com/#code>`]:
      "https://example.com/a <https://example.com/>",
    "https://example.com/?a[b][c]=(1)&key=code": "https://example.com/",
    "https://example.com/#v1.abc_.code": "https://example.com/",
    "https://example.com/?a[]#code https://example.com/?q=(a).code":
      "https://example.com/ https://example.com/",
    "https://example.com/?q=x_;key=code, b": "https://example.com/, b",
  };
  for (const [text, shown] of Object.entries(cases)) {
    await put("pond", {}, text);
    expect((await one("pond"))!.text).toBe(shown);
  }
  // Whatever a code is made of, no part of it is left.
  const signs = "abcXYZ019-_.~*()[]'!,;:=&/?#%+";
  const random = () =>
    [...crypto.getRandomValues(new Uint8Array(24))]
      .map((one) => signs[one % signs.length])
      .join("");
  for (let round = 0; round < 10; round++) {
    const parts = Array.from({ length: 250 }, () => `[a](https://example.com/#${random()}Q9) b`);
    await put("random", {}, parts.join("\n"));
    const lines = ((await one("random"))!.text as string).split("\n");
    expect(new Set(lines)).toEqual(new Set(["[a](https://example.com/) b"]));
  }
  // Something that is made to be slow.
  const began = performance.now();
  await put("slow", {}, `https://example.com/?${")".repeat(9_000)}x${"a)&".repeat(3_000)}`);
  expect(await one("slow")).toBeDefined();
  expect(performance.now() - began).toBeLessThan(1_000);
});

test("the states; what is put aside isn't there until it's open again", async () => {
  const { said, put, topics, one } = await place();
  const states = {
    ...{ open: "open", changing: "changing", changed: "changed", approved: "approved" },
    ...{ answered: "done", waiting: "waiting" },
  };
  for (const state of Object.keys(states)) await put(state, { state });
  await put("aside", { state: "later" });
  const all = await topics.read();
  expect(Object.fromEntries(all.map(({ id, state }) => [id, state]))).toEqual(states);
  await put("aside");
  expect((await one("aside"))!.state).toBe("open");
  expect(said).toEqual([]);
});

test("pictures, a view, and addresses that aren't pictures", async () => {
  const { said, put, one } = await place();
  await put("pond", {}, "A line.", [
    ...["show/pond.svg | The drawing", `${WEB}a.png | From the web`, "show/pond.svg |"],
    ...["https://example.com/elsewhere/b.png | Elsewhere", "https://example.com/pictures/page"],
  ]);
  const { pictures, text } = (await one("pond"))!;
  const src = `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`;
  expect(pictures).toEqual([
    { src, text: "The drawing" },
    { src: `${WEB}a.png`, text: "From the web" },
    { src, text: "" },
  ]);
  expect(text).toBe(
    "A line.\n\n- Elsewhere: https://example.com/elsewhere/b.png\n- https://example.com/pictures/page",
  );
  await put("tasks", {}, "", ["view:tasks"]);
  expect(await one("tasks")).toMatchObject({ view: "tasks", pictures: [] });
  expect(said).toEqual([]);
});

test("a drawing never comes from elsewhere on this Mac, and the question is there without it", async () => {
  const { folder, said, put, topics } = await place();
  await writeFile(join(folder, "secret.svg"), SVG);
  await symlink(join(folder, "secret.svg"), join(folder, "show/link.svg"));
  const paths = { up: "show/../secret.svg", link: "show/link.svg", missing: "show/none.svg" };
  for (const [name, path] of Object.entries(paths)) await put(name, {}, "", [`${path} | The plan`]);
  for (let i = 0; i < 2; i++) {
    const all = await topics.read();
    expect(all).toHaveLength(3);
    for (const one of all)
      expect(one).toMatchObject({ pictures: [], text: "- The plan (is missing)", state: "open" });
  }
  expect(said.sort()).toEqual(
    ["link", "missing", "up"].map(
      (name) => `problem: the topic in ${name}.md: a drawing isn't in the folder`,
    ),
  );
});

test("no code in an address, no path on this Mac and nothing from another list gets out", async () => {
  const { said, folder, put, topics } = await place();
  const code = "made-up-code";
  const secret = [
    ...[`http://127.0.0.1/call/#v1.${code}`, `https://example.com/x?token=${code}`],
    ...[`https://me:${code}@example.com/y#${code}`, `/Users/somebody/${code}/x.png`],
    ...[`file:///Users/${code}.png`, `${WEB}a.html#${code}`, `show/../../${code}.svg`],
  ];
  await put("show", {}, "", [...secret.map((one) => `${one} | Look`), ...secret]);
  const words = secret.slice(0, 3).join(" and ");
  await put(
    "words",
    { title: `"See ${words}"`, ask: `"Is it ${words}?"` },
    `- (${words})\n- [ ] You: ${words}`,
    [`view:tasks | ${words}`, `show/pond.svg | ${words}`],
  );
  await writeFile(
    join(folder, "list.md"),
    `---\ntitle: List\nstate: open\nsince: "2026-05-04 10:00"\nshow:\n  - https://example.com/a\nnotes:\n  - ${code}\nother-notes:\n- ${code}\n---\n`,
  );
  const all = await topics.read();
  expect(all).toHaveLength(3);
  expect(JSON.stringify(all)).not.toContain(code);
  expect(said.join()).not.toContain(code);
  expect(all.find((one) => one.id === "show")!.text).toContain("- Look: https://example.com/x\n");
  expect(all.find((one) => one.id === "words")!.question).toBe(
    "Is it http://127.0.0.1/call/ and https://example.com/x and https://example.com/y?",
  );
  expect(all.find((one) => one.id === "list")!.text).toBe("- https://example.com/a");
});

test("other quotes and line ends are read as well", async () => {
  const { said, folder, topics } = await place();
  const lines = [
    ...["---", "title: 'The gardener''s pond' # the first one", "state: 'open'", "kind: look"],
    ...[
      "since: 2026-05-04 10:00",
      "ask:",
      "show:",
      '  - "show/pond.svg | The drawing"',
      "---",
      "A line.",
      "",
    ],
  ];
  await writeFile(join(folder, "pond.md"), lines.join("\r\n"));
  const [pond] = await topics.read();
  expect(pond).toMatchObject({ title: "The gardener's pond", state: "open", text: "A line." });
  expect(pond!.pictures).toMatchObject([{ text: "The drawing" }]);
  expect(said).toEqual([]);
});

test("a file that doesn't fit stops no other, is said once, and keeps its last state", async () => {
  const { folder, said, put, topics, one } = await place();
  await put("pond");
  await put("fence");
  expect(await topics.read()).toHaveLength(2);
  await writeFile(join(folder, "pond.md"), "---\ntitle: half writ");
  await put("beds", { state: "perhaps" });
  await put("shed", { since: "yesterday" });
  await writeFile(join(folder, "notes.txt"), "Not a topic");
  for (let i = 0; i < 3; i++)
    expect((await topics.read()).map(({ id }) => id).sort()).toEqual(["fence", "pond"]);
  expect((await one("pond"))!.title).toBe("About pond");
  expect(said.sort()).toEqual([
    "problem: the topic in beds.md: its state isn't known",
    "problem: the topic in pond.md: the facts at the top are missing; its last state stays",
    "problem: the topic in shed.md: topic 1 of 1: a topic's since doesn't fit",
  ]);
  await rm(join(folder, "pond.md"));
  expect(await one("pond")).toBeUndefined();
  await rm(folder, { recursive: true });
  expect(topics.read()).rejects.toThrow("the folder with the topics can't be read");
});

test("however many are finished, the last ones are there, and the open ones all", async () => {
  const { folder, put, topics } = await place();
  for (let i = 0; i < 230; i++) {
    await put(`done-${i}`, { state: "answered" });
    // The last ones by when they were finished, not by name.
    await utimes(
      join(folder, `done-${i}.md`),
      1000 + (i % 7) * 1000 + i,
      1000 + (i % 7) * 1000 + i,
    );
  }
  for (let i = 0; i < 30; i++) await put(`open-${i}`);
  const all = await topics.read();
  expect(all.filter((one) => one.state === "open")).toHaveLength(30);
  const done = all.filter((one) => one.state === "done").map((one) => String(one.id));
  expect(done).toHaveLength(20);
  expect(done.every((id) => Number(id.slice(5)) % 7 === 6)).toBe(true);
});

test("the running program shows them, and asks the command for the view of a topic", async () => {
  const { folder, put } = await place();
  await put("pond", {}, "First.", []);
  await put("tasks", { since: '"2026-05-04 11:00"' }, "", ["view:tasks"]);
  await put("old", { state: "answered" });
  // As a command that shows lists of its own; they don't count here.
  const command = join(folder, "command.sh");
  await writeFile(
    command,
    // A task that waits stands only in the ordinary view, and stays in the list all the same.
    `[ "$AGENT_CANVAS_VIEW" ] || more='"topics":[{"id":"task-7","title":"A task","since":"2026-05-05 09:00","state":"open"},{"id":"pond","title":"Twice","since":"2026-05-05 09:00","state":"open"},{"id":"task-8","title":"No time","state":"open"}],'
sleep 0.3; printf '{"title":"View %s","who":"example","state":"working","go":5,"left":"Its own","pics":{"title":"x","ask":"","items":[{"src":"x","text":""}]},%s"cols":[{"h":"","items":[{"text":"From the command"}]}]}' "$AGENT_CANVAS_VIEW" "$more"`,
  );
  const shown: Review[] = [];
  const spy = spyOn(LiveRoom.prototype, "show").mockImplementation(
    (review) => void shown.push(review),
  );
  cleanup.push(() => spy.mockRestore());
  const offered = spyOn(LiveRoom.prototype, "offer");
  cleanup.push(() => offered.mockRestore());
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const state = join(folder, "state");
  await mkdir(state);
  const ending = new AbortController();
  const said: string[] = [];
  const running = start(
    {
      ...{ page: "http://127.0.0.1/", command: ["/bin/sh", command], topics: folder, everyMs: 50 },
      ...{ folder: state, ways: { brokers: [broker.url], stun: [] } },
    },
    (text) => void said.push(text),
    ending.signal,
  );
  cleanup.push(async () => (ending.abort(), await running));
  const until = async (right: (review: Review) => boolean) => {
    for (
      const end = Date.now() + 8000;
      !(shown.at(-1) && right(shown.at(-1)!));
      await Bun.sleep(20)
    )
      if (Date.now() > end) throw new Error(`Never came. The last one: ${shown.at(-1)?.title}`);
    return shown.at(-1)!;
  };
  const first = await until((one) => one.title === "View ");
  expect(first).toMatchObject({ left: "About pond · +2 more", pictures: null, countdown: null });
  const tell = (text: string) => new RunningFile(state).tell(text);
  await tell("show pond");
  const pond = await until((one) => one.title === "About pond");
  expect(pond).toMatchObject({ who: "example", state: "working", left: "About tasks · +1 more" });
  expect(pond.columns[0]!.entries.map((one) => one.icon + one.text)).toEqual([
    ...["✅About old", "❓About pond", "❓About tasks", "❓A task"],
  ]);
  // What the command has for the user stands in the same list, also while a topic is shown.
  expect(offered.mock.lastCall![0][0]).toMatchObject({
    ...{ name: "come-back", review: { sub: "3 open for you" } },
  });
  // Never the wrong view in between, also if the topic opens while the command is being asked.
  shown.length = 0;
  await Bun.sleep(150);
  await tell("show tasks");
  const tasks = await until((one) => one.title.startsWith("View"));
  expect(shown.map((one) => one.title)).toEqual(["View tasks"]);
  expect(tasks).toMatchObject({ left: "About pond · +1 more", pictures: null, countdown: null });
  expect(tasks.columns[0]!.entries[0]!.text).toBe("From the command");
  // Those that are wrong are left out, and it's said once.
  expect(said.filter((one) => one.startsWith("problem"))).toEqual([
    "problem: topic 2 of the command: its id is there already; topic 3 of the command: a topic's since doesn't fit. Left out; the others are shown",
  ]);

  // The command fails from now on. The topics come all the same, with the name; it's said once.
  await writeFile(command, "exit 1");
  await tell("show pond");
  expect(await until((one) => one.title === "About pond")).toMatchObject({ who: "example" });
  await tell("open");
  await until((one) => one.menu !== null);
  // What was closed doesn't stay; the command's last view comes back.
  await tell("close");
  await until((one) => one.menu === null && one.title === "View ");
  expect(said.filter((one) => one.startsWith("problem"))).toHaveLength(2);
});

test("a command that fails from the start: the sentence first, and a topic when it's asked for", async () => {
  const { folder, put } = await place();
  await put("pond", {});
  const shown: Review[] = [];
  const spy = spyOn(LiveRoom.prototype, "show").mockImplementation(
    (review) => void shown.push(review),
  );
  cleanup.push(() => spy.mockRestore());
  const broker = startBroker();
  cleanup.push(() => broker.stop());
  const state = join(folder, "state");
  await mkdir(state);
  const ending = new AbortController();
  const running = start(
    {
      ...{ page: "http://127.0.0.1/", command: ["/usr/bin/false"], topics: folder, everyMs: 50 },
      ...{ folder: state, ways: { brokers: [broker.url], stun: [] } },
    },
    () => {},
    ending.signal,
  );
  cleanup.push(async () => (ending.abort(), await running));
  const until = async (right: () => boolean) => {
    for (const end = Date.now() + 8000; !right(); await Bun.sleep(20))
      if (Date.now() > end) throw new Error(`Never came. The last one: ${shown.at(-1)?.title}`);
  };
  await until(() => shown.length > 0);
  expect(new Set(shown.map((one) => one.title))).toEqual(
    new Set(["You're connected. Nothing is being shown right now."]),
  );
  await new RunningFile(state).tell("show pond");
  await until(() => shown.at(-1)!.title === "About pond");
});
