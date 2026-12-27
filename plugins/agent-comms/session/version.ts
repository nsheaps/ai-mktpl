import { readFileSync } from "node:fs";
import { join } from "node:path";

const manifest = join(import.meta.dir, "..", ".claude-plugin", "plugin.json");
export const VERSION: string = JSON.parse(readFileSync(manifest, "utf8")).version;

/** What people call this build, such as a number, or its commit. Whoever makes one writes the file. */
function build(): string | undefined {
  try {
    const file = join(import.meta.dir, "..", "..", "..", "complete");
    const { name, commit } = JSON.parse(readFileSync(file, "utf8"));
    return [name, commit].find((one) => typeof one === "string")?.slice(0, 12);
  } catch {
    return undefined;
  }
}
export const BUILD = build();
