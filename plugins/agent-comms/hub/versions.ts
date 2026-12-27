// Which version of each part is running, so that nobody has to ask the user.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Frame } from "./frames";

const NUMBERS = /^\d{1,5}(\.\d{1,5}){1,3}$/;
const BUILD = /^\d{1,6}$/;

export interface Version {
  version?: string;
  /** What people call the build, such as a number. The version alone stays the same over many builds. */
  buildName?: string;
}

/** The hub's own. */
export interface OwnVersion extends Version {
  /** The commit it was made from, short, and the day. */
  build?: string;
  builtAt?: string;
}

/** What another part says about itself: only digits and dots. Anything else is left out, never refused. */
export function versionOf({ version, buildName }: Frame): Version {
  return {
    ...(typeof version === "string" && NUMBERS.test(version) ? { version } : {}),
    ...(typeof buildName === "string" && BUILD.test(buildName) ? { buildName } : {}),
  };
}

/** Whoever makes a build notes its commit, name and day in the file `complete` beside `plugins/`. */
export function buildOf(plugin: string): OwnVersion {
  try {
    const file = readFileSync(join(plugin, "..", "..", "complete"), "utf8");
    const { commit, name, day } = JSON.parse(file);
    return {
      ...versionOf({ buildName: name }),
      ...(/^[0-9a-f]{8,40}$/.test(commit) ? { build: commit.slice(0, 8) } : {}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(day) ? { builtAt: day } : {}),
    };
  } catch {
    return {}; // Installed in another way, or the source itself.
  }
}
