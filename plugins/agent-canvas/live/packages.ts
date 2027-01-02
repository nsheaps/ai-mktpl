// Two packages connect this computer with a public page. A plugin that was installed comes without
// them, and they are fetched only after somebody has said yes. The local page needs none.
import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { BunPlugin } from "bun";

const LINK = join(import.meta.dir, "../agent-comms/link");
const LIMIT_MS = 120_000;

const dataFolder = () =>
  join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "agent-canvas");

/** An older one can't read the lock file, and says so only where nobody sees it. */
const NEEDS_BUN = "1.4.0";
export const canFetch = (version: string) => Bun.semver.order(version, NEEDS_BUN) >= 0;

export const ASK = [
  "A page outside of this computer needs two packages from npm that aren't here yet, about 10 MB:",
  "node-datachannel 0.33.7 (MPL-2.0, with detect-libc, Apache-2.0) and @noble/hashes 2.5.1 (MIT).",
  "Nothing was done. After the user's yes, add --fetch-packages once.",
].join("\n");

async function filesOf(link: string): Promise<string[]> {
  const files = ["package.json", "bun.lock"];
  for await (const file of new Bun.Glob("{browser,common,mac}/*.ts").scan(link)) files.push(file);
  return files.sort();
}

/** The folder of the link with its packages. They go into a folder for data, together with the link's
 *  own files: that of the plugin changes with each version and isn't for writing. */
export async function linkWithPackages(
  fetch: boolean,
  {
    link = LINK,
    data = dataFolder(),
    signal,
  }: { link?: string; data?: string; signal?: AbortSignal } = {},
): Promise<string> {
  if (existsSync(join(link, "node_modules", "node-datachannel"))) return link;
  const files = await filesOf(link);
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of files) hash.update(`${file}\n${await Bun.file(join(link, file)).text()}\n`);
  const target = join(data, "packages", `link-${hash.digest("hex").slice(0, 16)}`);
  if (existsSync(target)) return target;
  if (!fetch) throw new Error(ASK);
  if (!canFetch(Bun.version))
    throw new Error(
      `Fetching the packages needs Bun 1.4 or later, and this is ${Bun.version}. Nothing was done.`,
    );
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  // Complete or not there at all, also if this process ends in the middle.
  const part = await mkdtemp(join(dirname(target), "part-"));
  try {
    for (const file of files) {
      await mkdir(join(part, dirname(file)), { recursive: true });
      await copyFile(join(link, file), join(part, file));
    }
    // Exactly those of the lock file, and nothing of them runs while they are fetched.
    const child = Bun.spawn(
      [process.execPath, "install", "--frozen-lockfile", "--production", "--ignore-scripts"],
      {
        ...{ cwd: part, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
        ...{ timeout: LIMIT_MS, signal },
      },
    );
    if ((await child.exited) !== 0)
      throw new Error("The packages couldn't be fetched. Nothing was changed.");
    await rename(part, target).catch((error: unknown) => {
      if (!existsSync(target)) throw error; // Else another program was faster.
    });
  } finally {
    await rm(part, { recursive: true, force: true });
  }
  return target;
}

/** For building a page: takes the link from that folder, because there its packages are. */
export const linkFrom = (link: string): BunPlugin => ({
  name: "link",
  setup(build) {
    build.onResolve({ filter: /agent-comms\/link\/browser\/index$/ }, () => ({
      path: join(link, "browser/index.ts"),
    }));
  },
});
