import { expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toReview } from "../live/review.ts";
import {
  main,
  pageFrom,
  type Pull,
  searchFor,
  stageOf,
  whyNotPassed,
  within,
} from "../src/pulls.ts";

const NOW = Date.parse("2026-05-04T18:00:00Z");
const pull = (number: number, head: string, base: string, other: Partial<Pull> = {}): Pull => ({
  id: String(number),
  ...{ number, title: `feat(pond): part ${number}`, headRefName: head, baseRefName: base },
  ...{ url: `https://example.com/garden/pull/${number}`, isDraft: true, mergeable: "MERGEABLE" },
  ...{ updatedAt: "2026-05-04T12:00:00Z", isCrossRepository: false, reviewDecision: null },
  repository: { nameWithOwner: "someone/garden", defaultBranchRef: { name: "main" } },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  ...other,
});
const shed = { repository: { nameWithOwner: "someone/shed", defaultBranchRef: { name: "main" } } };
const tests = (state: string) => ({
  commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] },
});

test("the pull requests stand on each other as their branches do, the nearest to merging first", () => {
  const pulls = [
    pull(1, "a", "main"),
    pull(3, "c", "b", tests("FAILURE")),
    pull(2, "b", "a"),
    pull(4, "d", "a", { isDraft: false }),
    pull(5, "alone", "main"),
    // The same names in another repository, and from a fork, are other branches.
    pull(6, "a", "old", { ...shed, isDraft: false }),
    pull(7, "x", "a", shed),
    pull(8, "alone", "main", { isCrossRepository: true }),
    pull(9, "y", "z"),
    pull(10, "z", "y"), // In a circle: nothing to stand on, so it's only counted.
  ];
  const page = pageFrom({ at: NOW, pulls }, "someone/garden", NOW);
  const shown = page.cols.map(({ h, items }) => [
    h,
    ...items.flatMap(({ text, note, sub }) => [
      `${text} (${note})`,
      ...sub.map((one) => `${"-".repeat(one.level)} ${one.text} (${one.note})`),
    ]),
  ]);
  expect(shown).toEqual([
    [
      "garden",
      "#1 pond: part 1 (draft, tests pass)",
      "- #4 pond: part 4 (ready, tests pass)",
      "- #2 pond: part 2 (draft, tests pass)",
      "-- #3 pond: part 3 (draft, tests fail)",
    ],
    [
      "shed",
      "#6 pond: part 6 (not on main, ready, tests pass)",
      "- #7 pond: part 7 (draft, tests pass)",
    ],
  ]);
  expect(page.sub).toContain("4 more aren't stacked");
  // Without room, what is furthest from being merged goes first.
  expect(
    page.cols.flatMap(({ items }) => items.flatMap(({ sub }) => sub.map((one) => one.goes))),
  ).toEqual([4, 3, 2, 1]);
  expect(pageFrom({ at: NOW - 16 * 60_000, pulls }, "", NOW).sub).toContain(
    "hasn't answered since",
  );

  const review = toReview(page);
  expect(review.columns[0]!.entries[0]!.href).toBe("https://example.com/garden/pull/1");
  expect(review.columns[0]!.entries[0]!.detailsMore.map(({ level }) => level)).toEqual([1, 1, 2]);
  expect(toReview(JSON.parse(JSON.stringify(review)))).toEqual(review);
});

test("a link leads only to the web, and no address in a title gets out", () => {
  const items = ["javascript:alert(1)", "http://example.com/", 'https://example.com/"x'].map(
    (href) => ({ text: "a", href, sub: [{ text: "b", href, level: 99 }] }),
  );
  const { entries } = toReview({ kind: "progress", cols: [{ items }] }).columns[0]!;
  for (const one of entries)
    expect([one.href, one.detailsMore]).toEqual(["", [{ href: "", note: "", level: 8 }]]);
  const secret = pull(1, "a", "main", {
    title: "fix: see https://example.com/x and me@example.com",
  });
  const page = pageFrom({ at: NOW, pulls: [secret, pull(2, "b", "a")] }, "", NOW);
  expect(page.cols[0]!.items[0]!.text).toBe("#1 see (link) and (email address)");
});

test("how far one is", () => {
  const note = (other: Partial<Pull>) => stageOf(pull(1, "a", "main", other)).note;
  expect(note({ mergeable: "CONFLICTING" })).toBe("draft, conflict");
  expect(note({ commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })).toBe(
    "draft, no tests",
  );
  expect(note({ isDraft: false, reviewDecision: "APPROVED", ...tests("PENDING") })).toBe(
    "approved, tests running",
  );
  expect(note({ isDraft: false, reviewDecision: "CHANGES_REQUESTED", ...tests("ERROR") })).toBe(
    "changes wanted, tests fail",
  );
});

test("a test that GitHub never started hasn't failed", () => {
  const never = {
    conclusion: "FAILURE",
    annotations: { nodes: [{ message: "The job was not started because a budget is used up." }] },
  };
  const failed = { conclusion: "FAILURE", annotations: { nodes: [{ message: "Exit code 1" }] } };
  const stopped = { conclusion: "CANCELLED", annotations: { nodes: [] } };
  const [passed, runs] = [{ conclusion: "SUCCESS" }, { conclusion: null }];
  expect(whyNotPassed([never, passed, runs, never])).toBe("not run");
  expect(whyNotPassed([never, stopped, { conclusion: "SKIPPED" }])).toBe("stopped");
  expect(whyNotPassed([never, failed])).toBeUndefined();
  expect(whyNotPassed([never, { state: "FAILURE" }])).toBeUndefined();
  expect(whyNotPassed([])).toBeUndefined();
  const one = pull(1, "a", "main", { ...tests("FAILURE"), tests: "not run" });
  expect(stageOf(one)).toEqual({ note: "draft, tests not run", rank: 17 });
});

test("a repository can be left out, however its name is written", () => {
  const pulls = [pull(1, "a", "main"), pull(2, "b", "a"), pull(3, "a", "main", shed)];
  const page = pageFrom(
    { at: NOW, pulls: within(pulls, { only: [], without: ["Someone/Garden"] }) },
    "",
    NOW,
  );
  expect(page.cols).toEqual([]);
  expect(page.sub).toContain("1 more aren't stacked");
});

test("only some repositories, also when a new one comes along", () => {
  const pulls = [pull(1, "a", "main"), pull(2, "b", "a"), pull(3, "a", "main", shed)];
  const only = [shed.repository!.nameWithOwner.toUpperCase()];
  expect(within(pulls, { only, without: [] }).map((one) => one.number)).toEqual([3]);
  expect(within(pulls, { only, without: only })).toEqual([]);
  // GitHub would add everything of the account to the one repository.
  expect(searchFor("someone", { only: ["someone/a", "someone/b"], without: [] })).toBe(
    "repo:someone/a repo:someone/b is:pr is:open archived:false",
  );
  expect(searchFor("someone", { only: [], without: ["someone/a"] })).toBe(
    "user:someone is:pr is:open archived:false -repo:someone/a",
  );
});

test("a repository of somebody else, or one that GitHub doesn't know, is asked for nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "canvas-prs-"));
  const path = process.env.PATH;
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await writeFile(
      join(folder, "gh"),
      `#!/bin/sh\necho "$@" >>'${folder}/asked'\n[ "$2" = repos/someone/old ] && echo someone/new && exit\necho "not found" >&2; exit 1\n`,
      { mode: 0o755 },
    );
    process.env.PATH = `${folder}:${path}`;
    const run = (...more: string[]) =>
      main(["--owner", "someone", "--folder", folder, "--ask", ...more]);
    expect(await run("--only", "other/garden")).toBe(1);
    expect(await Bun.file(join(folder, "asked")).exists()).toBe(false);
    expect(await run("--without", "someone/gardn")).toBe(1);
    expect(said.mock.lastCall![0]).toContain("someone/gardn: gh: not found");
    expect(await run("--only", "someone/old")).toBe(1);
    expect(said.mock.lastCall![0]).toContain("someone/old is called someone/new now");
    expect(await readFile(join(folder, "asked"), "utf8")).not.toContain("graphql");

    // What was heard with other limits isn't shown, or a name written wrong would let through the rest.
    const pulls = [
      pull(1, "a", "main"),
      pull(2, "b", "a"),
      { ...pull(3, "a", "main", shed), id: "s" },
    ];
    const shown = async (asked: string | undefined, ...more: string[]) => {
      await writeFile(
        join(folder, "someone.json"),
        JSON.stringify({ at: Date.now(), pulls, asked }),
      );
      await writeFile(join(folder, "someone.asking"), "");
      const log = spyOn(console, "log").mockImplementation(() => {});
      await main(["--owner", "someone", "--folder", folder, ...more]);
      const { sub } = JSON.parse(log.mock.lastCall![0] as string) as { sub: string };
      log.mockRestore();
      return sub;
    };
    const asked = '[[],["someone/shed"]]';
    expect(await shown(asked, "--without", "someone/Shed")).toContain("0 more aren't stacked");
    expect(await shown(asked, "--without", "someone/shd")).toBe("asking GitHub…");
    expect(await shown(asked)).toBe("asking GitHub…");
    expect(await shown(undefined)).toBe("asking GitHub…");
  } finally {
    process.env.PATH = path;
    said.mockRestore();
    await rm(folder, { recursive: true });
  }
});
