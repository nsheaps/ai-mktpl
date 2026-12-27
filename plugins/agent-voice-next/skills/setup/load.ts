// For setup.sh: really loads packages once, in a program of its own, and ends with 0 only if that went
// well. A file can be cut off, or this Mac can refuse it: then macOS may end this program without a word.
// No model is loaded and nothing is started.
//
//   load.ts link <folder of agent-comms> [folder with the packages]
//   load.ts speech [folder with the packages]
//   load.ts page <folder of agent-comms>        builds the call's page into a temporary folder and deletes it again
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { find, isUsable } from "../../speech/packages.ts";
import { folder } from "../../speech/settings.ts";

const [part, ...rest] = process.argv.slice(2);
if (part === "link") {
  const [comms, place] = rest as [string, string | undefined];
  const { LINK, usePackages } = await import(join(comms, "link/mac/packages.ts"));
  const why = await usePackages(LINK, place);
  if (why) throw new Error(why);
} else if (part === "page") {
  const from = join(rest[0]!, "page");
  const out = mkdtempSync(join(tmpdir(), "agent-voice-page-"));
  try {
    const { packagesAt } = await import(join(from, "own.ts"));
    await (await import(join(from, "build.ts"))).build({ out, packages: packagesAt(folder()) });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
} else {
  const [place] = rest;
  if (place && !(await isUsable(place))) throw new Error("Speech's packages can't be used.");
  const file = place ? Bun.resolveSync("transcribe-cpp", place) : await find("transcribe-cpp");
  // The import doesn't load the compiled library yet. Its version comes out of it.
  (await import(file)).version();
}
process.exit(0);
