// Where the hub keeps its files, and the version it belongs to.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const plugin = resolve(import.meta.dir, "..");

export const version: string = JSON.parse(
  readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8"),
).version;

export const folder = (): string => process.env.AGENT_COMMS_DIR || join(homedir(), ".agent-comms");

/** Makes the folders, and refuses one that somebody else could have prepared. */
export function prepare(root: string): void {
  for (const path of [root, ...["run", "calls", "log"].map((name) => join(root, name))]) {
    if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
    const found = lstatSync(path);
    if (!found.isDirectory() || found.uid !== process.getuid?.())
      throw new Error(`${path} must be a folder that belongs to you.`);
    if ((found.mode & 0o077) !== 0) chmodSync(path, 0o700);
  }
}
