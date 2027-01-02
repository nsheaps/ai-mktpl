// The canvas's page of stacked pull requests: which stands on which, and how far each one is. All of it
// comes from GitHub, and it only reads. GitHub takes a while to answer, so that happens beside it: what
// was last heard is shown at once.
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cleaned } from "./tasks.ts";

const USAGE = `Usage: canvas-prs --owner <account> [--first <owner/repository>]
                  [--only <owner/repository>]... [--without <owner/repository>]...
Prints the page of stacked pull requests. What it shows is at most about five minutes old.
--only: nothing but this repository is asked for, kept or shown, also when a new one comes along.
--without: nothing of this repository is. Both may be given several times. If GitHub doesn't know one of
these names, it isn't asked for anything, because a name written wrong would let through what it shouldn't.
canvas-prs --owner <account> --ask asks GitHub now, and says what goes wrong. Needs \`gh\`, signed in.`;

const MINUTE = 60_000;
const NEW_MS = 5 * MINUTE;
/** Longer than GitHub ever takes, so that nobody asks twice at the same time. */
const ASKING_MS = 4 * MINUTE;
const LATE_MS = 15 * MINUTE;
const MOST_PAGES = 50;
const MOST_COLUMNS = 12;

/** More at a time and GitHub gives up. */
const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 40, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      id number title url isDraft updatedAt headRefName baseRefName isCrossRepository reviewDecision mergeable
      repository { nameWithOwner defaultBranchRef { name } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    } }
  }
}`;

/** GitHub counts a test as failed that it never started, for example without a budget left. */
const CHECKS = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest { id commits(last: 1) { nodes { commit { statusCheckRollup {
    contexts(first: 100) { nodes {
      ... on CheckRun { conclusion annotations(first: 5) { nodes { message } } }
      ... on StatusContext { state }
    } }
  } } } } } }
}`;
const CHECKS_AT_ONCE = 20;

export type Check = {
  conclusion?: string | null;
  annotations?: { nodes: { message: string }[] };
  state?: string;
};

export type Pull = {
  id: string;
  /** Why its tests count as failed, if none of them has. */
  tests?: "not run" | "stopped" | undefined;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  updatedAt: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  reviewDecision: string | null;
  mergeable: string;
  repository: { nameWithOwner: string; defaultBranchRef: { name: string } | null };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
};
type Heard = {
  /** The limits it was asked with. */
  asked?: string;
  at: number;
  pulls: Pull[];
};
type Line = { text: string; href: string; note: string; since: string };
type Below = Line & { level: number; goes: number };

/** How far it is, and how near to being merged: the lower the number, the nearer. */
export function stageOf(pull: Pull): { note: string; rank: number } {
  const tests = pull.commits.nodes[0]?.commit.statusCheckRollup?.state;
  const [says, rank] =
    pull.mergeable === "CONFLICTING"
      ? ["conflict", 4]
      : tests === undefined
        ? ["no tests", 2]
        : pull.tests
          ? [`tests ${pull.tests}`, 2]
          : tests === "SUCCESS"
            ? ["tests pass", 0]
            : tests === "PENDING" || tests === "EXPECTED"
              ? ["tests running", 1]
              : ["tests fail", 3];
  const asked = pull.reviewDecision === "CHANGES_REQUESTED";
  const how = pull.isDraft
    ? "draft"
    : asked
      ? "changes wanted"
      : pull.reviewDecision === "APPROVED"
        ? "approved"
        : "ready";
  const before = { approved: 0, ready: 5, "changes wanted": 10, draft: 15 }[how];
  return { note: `${how}, ${says}`, rank: before + (rank as number) };
}

/** Undefined if a test has really failed, or if it can't be told. */
export function whyNotPassed(checks: Check[]): Pull["tests"] {
  const fine = ["SUCCESS", "NEUTRAL", "SKIPPED"];
  const wrong = checks.filter(({ conclusion, state }) => {
    const says = conclusion ?? state;
    return says && says !== "PENDING" && says !== "EXPECTED" && !fine.includes(says);
  });
  const never = ({ annotations }: Check) =>
    annotations?.nodes.some(({ message }) => /\bjob was not started\b/i.test(message)) ?? false;
  if (wrong.length === 0) return undefined;
  if (wrong.every(never)) return "not run";
  return wrong.every((one) => never(one) || one.conclusion === "CANCELLED") ? "stopped" : undefined;
}

/** Without the kind of change in front: "feat(agent-canvas): a list" is "agent-canvas: a list". */
const wordsOf = ({ number, title }: Pull) =>
  `#${number} ${cleaned(title)
    .replace(/^\w+(?:\(([^)]*)\))?!?:\s*/, (_, part?: string) => (part ? `${part}: ` : ""))
    .slice(0, 300)}`;

const nearest = (a: Pull, b: Pull) =>
  stageOf(a).rank - stageOf(b).rank || b.updatedAt.localeCompare(a.updatedAt);

/** What stands on what. A pull request from a fork has its branch elsewhere, so nothing stands on it. */
function stacksOf(pulls: Pull[]) {
  const by = new Map<string, Pull>();
  for (const one of pulls)
    if (!one.isCrossRepository && !by.has(one.headRefName)) by.set(one.headRefName, one);
  const on = new Map<Pull, Pull[]>();
  const roots: Pull[] = [];
  for (const one of pulls) {
    const base = by.get(one.baseRefName);
    if (base && base !== one) on.set(base, [...(on.get(base) ?? []), one]);
    else roots.push(one);
  }
  const above = (one: Pull, level = 1): { pull: Pull; level: number }[] =>
    (on.get(one) ?? [])
      .sort(nearest)
      .flatMap((pull) => [{ pull, level }, ...above(pull, level + 1)]);
  return roots
    .filter((one) => on.has(one))
    .sort(nearest)
    .map((root) => ({ root, above: above(root) }));
}

export type Limits = { only: string[]; without: string[] };

/** GitHub tells no capitals from small letters in a name. */
export const within = (pulls: Pull[], { only, without }: Limits): Pull[] => {
  const has = (names: string[], one: Pull) =>
    names.some((name) => name.toLowerCase() === one.repository.nameWithOwner.toLowerCase());
  return pulls.filter((one) => (only.length === 0 || has(only, one)) && !has(without, one));
};

/** GitHub adds up what `user:` and `repo:` find, so there's only one of them. */
export const searchFor = (owner: string, { only, without }: Limits): string =>
  [
    ...(only.length > 0 ? only.map((one) => `repo:${one}`) : [`user:${owner}`]),
    "is:pr is:open archived:false",
    ...without.map((one) => `-repo:${one}`),
  ].join(" ");

export function pageFrom({ at, pulls }: Heard, first = "", now = Date.now()) {
  const line = (one: Pull): Line => ({
    ...{ text: wordsOf(one), href: one.url, note: stageOf(one).note, since: one.updatedAt },
  });
  let count = 0;
  const byRepository = Map.groupBy(pulls, (one) => one.repository.nameWithOwner);
  const found = [...byRepository]
    .map(([name, own]) => ({ name, stacks: stacksOf(own) }))
    .filter(({ stacks }) => stacks.length > 0)
    .map((one) => {
      for (const { above } of one.stacks) count += 1 + above.length;
      return one;
    })
    .sort(
      (a, b) =>
        Number(b.name === first) - Number(a.name === first) ||
        nearest(a.stacks[0]!.root, b.stacks[0]!.root),
    )
    .slice(0, MOST_COLUMNS);
  const cols = found.map(({ name, stacks }) => ({
    h: name.split("/")[1]!,
    items: stacks.map(({ root, above }) => {
      const main = root.repository.defaultBranchRef?.name;
      const own = line(root);
      // The one it stood on is closed, or was never a pull request.
      if (main && root.baseRefName !== main) own.note = `not on ${main}, ${own.note}`;
      const sub: Below[] = above.map(({ pull, level }) => ({ ...line(pull), level, goes: 0 }));
      return { ...own, sub };
    }),
  }));
  // When there isn't enough room, those furthest from being merged go first.
  const all = cols.flatMap(({ items }) => items.flatMap(({ sub }) => sub));
  all.reverse().forEach((one, i) => (one.goes = i + 1));
  const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return {
    title: "Stacked pull requests",
    kind: "progress",
    sub: [
      "each one waits for the one it stands on",
      `${pulls.length - count} more aren't stacked`,
      now - at > LATE_MS ? `GitHub hasn't answered since ${time}` : `from GitHub at ${time}`,
    ].join(" · "),
    cols,
  };
}

async function gh(...args: string[]): Promise<string> {
  const asked = Bun.spawn(["gh", "api", ...args], {
    ...{ stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: MINUTE },
    env: process.env, // Or it looks for `gh` where it was at the start.
  });
  const [said, wrong] = await Promise.all([
    new Response(asked.stdout).text(),
    new Response(asked.stderr).text(),
  ]);
  if ((await asked.exited) !== 0) throw new Error(`gh: ${wrong.trim() || "no answer"}`);
  return said;
}

const github = async <T>(query: string, more: string[]): Promise<T> =>
  JSON.parse(await gh("graphql", "-f", `query=${query}`, ...more)).data as T;

/** Fails if one of them isn't there, or has another name by now. */
async function check(names: string[]): Promise<void> {
  for (const name of names) {
    const now = await gh(`repos/${name}`, "--jq", ".full_name").catch((error: Error) => {
      throw new Error(`${name}: ${error.message}`);
    });
    if (now.trim().toLowerCase() !== name.toLowerCase())
      throw new Error(`${name} is called ${now.trim()} now. Nothing was asked for.`);
  }
}

/** Looks closer at those that are shown and count as failed. */
async function lookCloser(pulls: Pull[]): Promise<void> {
  const byRepository = Map.groupBy(pulls, (one) => one.repository.nameWithOwner);
  const shown = [...byRepository.values()].flatMap((own) =>
    stacksOf(own).flatMap(({ root, above }) => [root, ...above.map(({ pull }) => pull)]),
  );
  const failed = shown.filter((one) =>
    ["FAILURE", "ERROR"].includes(one.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ""),
  );
  for (let i = 0; i < failed.length; i += CHECKS_AT_ONCE) {
    const some = failed.slice(i, i + CHECKS_AT_ONCE);
    type Looked = Pick<Pull, "id"> & {
      commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: Check[] } } } }[] };
    };
    const ids = some.flatMap(({ id }) => ["-f", `ids[]=${id}`]);
    const { nodes } = await github<{ nodes: (Looked | null)[] }>(CHECKS, ids);
    for (const one of some) {
      const looked = nodes.find((node) => node?.id === one.id)?.commits.nodes[0];
      one.tests = whyNotPassed(looked?.commit.statusCheckRollup?.contexts.nodes ?? []);
    }
  }
}

async function ask(owner: string, limits: Limits): Promise<Pull[]> {
  await check([...limits.only, ...limits.without]);
  const pulls: Pull[] = [];
  let after = "";
  for (let page = 0; page < MOST_PAGES; page++) {
    const next = after ? ["-f", `after=${after}`] : [];
    const { search } = await github<{
      search: { nodes: Pull[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
    }>(QUERY, ["-f", `q=${searchFor(owner, limits)}`, ...next]);
    const { nodes, pageInfo } = search;
    pulls.push(...nodes);
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  await lookCloser(pulls);
  return pulls;
}

export async function main(args: string[]): Promise<number> {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: {
      ...{ owner: text, first: text, folder: text, ask: { type: "boolean" } },
      ...{ only: { ...text, multiple: true }, without: { ...text, multiple: true } },
    },
  });
  const { owner, first, only = [], without = [] } = values;
  const limits = { only, without };
  const limited = JSON.stringify(
    [only, without].map((names) => names.map((one) => one.toLowerCase()).sort()),
  );
  // A name that's written wrong would leave nothing out, and nobody would notice.
  const right =
    [...only, ...without].every((one) => /^[\w-]+\/[\w.-]+$/.test(one)) &&
    only.every((one) => one.toLowerCase().startsWith(`${owner?.toLowerCase()}/`));
  if (!owner || !/^[\w-]+$/.test(owner) || !right) {
    console.error(USAGE);
    return 1;
  }
  // Titles of private repositories are in it, so only this account may read it.
  const folder = values.folder ?? join(homedir(), ".local/state/agent-canvas/pulls");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const [file, asking] = [join(folder, `${owner}.json`), join(folder, `${owner}.asking`)];
  const heard = async () => {
    try {
      const { at, pulls, asked } = JSON.parse(await readFile(file, "utf8")) as Heard;
      // With other limits, perhaps one that is written wrong now, it may hold what mustn't be shown.
      if (asked !== limited) return undefined;
      return { at, pulls: within(pulls, limits) };
    } catch {
      return undefined;
    }
  };
  const askNow = async () => {
    await writeFile(asking, "");
    try {
      const now: Heard = {
        at: Date.now(),
        asked: limited,
        pulls: within(await ask(owner, limits), limits),
      };
      await writeFile(`${file}.new`, JSON.stringify(now), { mode: 0o600 });
      await rename(`${file}.new`, file);
    } catch (error) {
      // The mark stays: the next one to ask waits a while, too.
      console.error(error instanceof Error ? error.message : String(error));
      return false;
    }
    await rm(asking, { force: true });
    return true;
  };
  if (values.ask) return (await askNow()) ? 0 : 1;
  const last = await heard();
  if (!last || Date.now() - last.at > NEW_MS) {
    const since = await stat(asking).then(
      ({ mtimeMs }) => mtimeMs,
      () => 0,
    );
    if (Date.now() - since > ASKING_MS) {
      await writeFile(asking, "");
      const again = [process.execPath, Bun.main, "--owner", owner, "--folder", folder, "--ask"];
      again.push(...only.flatMap((one) => ["--only", one]));
      again.push(...without.flatMap((one) => ["--without", one]));
      Bun.spawn(again, { stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
    }
  }
  const wait = {
    title: "Stacked pull requests",
    kind: "progress",
    sub: "asking GitHub…",
    cols: [],
  };
  console.log(JSON.stringify(last ? pageFrom(last, first) : wait));
  return 0;
}
