// `computer.json`: how this computer is connected to the user's other one. Only the user can read it.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

/** `made`: this side waits, and the other one calls. */
export function writeComputer(path: string, what: { code: string; made: boolean }): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const name = hostname().replace(/\.local$/, "") || "computer";
  writeFileSync(`${path}.new`, JSON.stringify({ ...what, id: `pc-${crypto.randomUUID()}`, name }), {
    mode: 0o600,
  });
  renameSync(`${path}.new`, path);
}
