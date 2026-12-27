import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Missing, SETUP } from "./engine.ts";
import { folder } from "./settings.ts";

const LIBRARY = "@transcribe-cpp/darwin-arm64-metal";
const FILES = ["transcribe", "ggml", "ggml-base", "ggml-cpu", "ggml-metal"];
/**
 * What transcribe-cpp 0.6.0 needs on a Mac with Apple's chip. It is looked for before
 * the import, because Bun remembers an import that has failed, also after the file has come.
 */
export const NEEDED = [
  "transcribe-cpp/dist/index.js",
  "koffi/package.json",
  "@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node",
  `${LIBRARY}/contract.json`,
  ...FILES.map((file) => `${LIBRARY}/lib${file}.dylib`),
];

/**
 * Where the setup puts the packages of the lock file, complete or not at all. Another lock file has
 * another folder: the first 16 hex digits of the SHA-256 over package.json, a line break and bun.lock.
 * The link does the same. The setup calls this before there are any, so this file must not need one.
 */
export function packagesFolder(data = folder(), here = import.meta.dir): string {
  const files = ["package.json", "bun.lock"];
  const all = files.map((file) => readFileSync(join(here, file), "utf8")).join("\n");
  return join(
    data,
    "packages",
    `speech-${createHash("sha256").update(all).digest("hex").slice(0, 16)}`,
  );
}

function isThere(name: string, place: string): boolean {
  const apple = process.platform === "darwin" && process.arch === "arm64";
  const needed = name === "transcribe-cpp" && apple ? NEEDED : [];
  return [`${name}/package.json`, ...needed].every((file) =>
    existsSync(join(place, "node_modules", file)),
  );
}

/** For the setup: whether speech can use the packages in this folder. If not, they have to be made anew. */
export async function isUsable(place: string): Promise<boolean> {
  if (!isThere("transcribe-cpp", place)) return false;
  try {
    await import(Bun.resolveSync("transcribe-cpp", place));
    return true;
  } catch {
    return false;
  }
}

/** Another one as soon as the setup has put a new folder in its place. */
const mark = (path: string) =>
  [path, dirname(path)].map((one) => statSync(one, { throwIfNoEntry: false })?.ino).join();

let damaged: { path: string; was: string } | undefined;

/** The import of this file has failed. Bun remembers that as long as this process runs. */
export function noteDamaged(path: string) {
  damaged ??= { path, was: mark(path) };
}

/** Whether there are others now in place of damaged ones, so that a new process can use them. */
export const isRenewed = () =>
  damaged !== undefined && existsSync(damaged.path) && mark(damaged.path) !== damaged.was;

/**
 * Finds a package beside this file or where the setup puts it. Nothing is ever installed here. Bun
 * would do that by itself for a folder without `node_modules`, so it is asked only for what is there.
 */
export async function find(name: string, here = import.meta.dir, data = folder()): Promise<string> {
  if (isThere(name, here)) return Bun.resolveSync(name, here);
  const place = packagesFolder(data, here);
  if (isThere(name, place)) return Bun.resolveSync(name, place);
  throw new Missing(`Speech's packages are missing or incomplete. ${SETUP}`);
}
