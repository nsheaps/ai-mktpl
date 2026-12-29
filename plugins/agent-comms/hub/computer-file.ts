// `computer.json`: how this computer is connected to the user's other one. Only the user can read it.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

/** Of this connection, not of the computer. */
export const newId = (): string => `pc-${crypto.randomUUID()}`;

/** `what`: `code`, or `reference` and `token`; and `made`. */
export function writeComputer(path: string, what: object, id = newId()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const name = hostname().replace(/\.local$/, "") || "computer";
  writeFileSync(`${path}.new`, JSON.stringify({ ...what, id, name }), { mode: 0o600 });
  renameSync(`${path}.new`, path);
}
