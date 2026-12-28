// The link's packages: finds them, or says what is missing. Nothing is ever fetched here.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Without these there is no link, and trying again changes nothing. The hub knows this number. */
export const CANT_START = 78;

/** What the link imports from them. */
export const MODULES = [
  "node-datachannel",
  "@noble/hashes/hkdf.js",
  "@noble/hashes/scrypt.js",
  "@noble/hashes/sha2.js",
  "@noble/hashes/utils.js",
];

let used: string | undefined;
/** Loads something that a call doesn't need, so that it can't stop one. After `usePackages`. */
export const fromPackages = (name: string) => import(Bun.resolveSync(name, used ?? LINK));

/** The link's own folder, with `package.json` and `bun.lock`. */
export const LINK = join(import.meta.dir, "..");
/** What the user has to do if packages are missing. */
export const SETUP = "Type /agent-voice-next:setup in Claude Code.";

/**
 * Where the setup puts the link's packages: this folder then has a `node_modules`. It is in the folder for data,
 * because the plugin's own is replaced with each version, and changes only when the packages do.
 */
export function packagesFolder(data = dataFolder(), link = LINK): string {
  // Not `Bun.hash`: nobody promises that it stays the same in the next Bun.
  const files = ["package.json", "bun.lock"].map((file) => readFileSync(join(link, file), "utf8"));
  const hash = new Bun.CryptoHasher("sha256").update(files.join("\n"));
  return join(data, "packages", `link-${hash.digest("hex").slice(0, 16)}`);
}

const dataFolder = () => process.env.AGENT_COMMS_DIR || join(homedir(), ".agent-comms");

/**
 * Loads the packages, from beside the link if they are complete there, as in development, else from the folder for
 * data, and makes the link's imports find them. Returns why that isn't possible. A file can be missing or cut off
 * although the package's name and version are there, so only loading them shows it.
 */
export async function usePackages(
  link = LINK,
  data = packagesFolder(),
): Promise<string | undefined> {
  const isBeside = missing(link, link).length === 0;
  const place = isBeside ? link : data;
  // No path: it has the name of the account in it.
  const where = isBeside ? "beside the link" : "in the data folder";
  const todo = isBeside ? "Install the packages beside the link again." : SETUP;
  const lacks = missing(link, place);
  // What to do comes first: the hub cuts a very long line at its end.
  if (lacks.length > 0)
    return `${todo} The link's packages are missing ${where}: ${lacks.join(", ")}.`;
  used = place;
  const loaded = new Map<string, Record<string, unknown>>();
  for (const name of MODULES)
    try {
      loaded.set(name, await import(Bun.resolveSync(name, place)));
    } catch {
      return `${todo} The link's packages ${where} are damaged: ${name} can't be loaded.`;
    }
  if (!isBeside)
    Bun.plugin({
      name: "the link's packages",
      setup(build) {
        for (const [name, exports] of loaded)
          build.module(name, () => ({ loader: "object", exports }));
      },
    });
  return undefined;
}

interface Manifest {
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/**
 * What the link in `folder` needs and `place` doesn't have. Reads the files only. To ask Bun would be wrong:
 * without `node_modules` it fetches what it doesn't find.
 */
export function missing(
  folder: string,
  place = folder,
  platform = `${process.platform}-${process.arch}`,
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const need = (from: string, name: string, wanted: string) => {
    const at = find(place, from, name);
    if (!at) return void found.push(`${name} ${wanted}`);
    const { version = "?", dependencies, optionalDependencies } = manifest(at) ?? {};
    if (!Bun.semver.satisfies(version, wanted))
      return void found.push(`${name} ${wanted} (${version} is there)`);
    if (seen.has(at)) return;
    seen.add(at);
    for (const [next, range] of Object.entries(dependencies ?? {})) need(at, next, range);
    // The program for this system, on Linux one of two.
    const programs = Object.entries(optionalDependencies ?? {}).filter(([next]) =>
      `${next}-`.includes(`/${platform}-`),
    );
    const isThere = ([next, range]: [string, string]) => {
      const program = find(place, at, next);
      return program && Bun.semver.satisfies(manifest(program)?.version ?? "?", range);
    };
    if (optionalDependencies && programs.length === 0) found.push(`${name} for ${platform}`);
    else if (programs.length > 0 && !programs.some(isThere))
      found.push(programs.map(([next, range]) => `${next} ${range}`).join(" or "));
  };
  for (const [name, wanted] of Object.entries(manifest(folder)?.dependencies ?? {}))
    need(place, name, wanted);
  return found;
}

/** As Bun looks for a package, but never outside `place`: what lies in the user's folder isn't ours. */
function find(place: string, from: string, name: string): string | undefined {
  if (!existsSync(place)) return undefined;
  const top = realpathSync(place);
  for (let at = realpathSync(from); at === top || at.startsWith(`${top}/`); at = dirname(at)) {
    const found = join(at, "node_modules", name);
    if (manifest(found)) return found;
  }
  return undefined;
}

function manifest(folder: string): Manifest | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
}
