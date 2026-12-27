// The link's log: times, states and sizes. Never a code, a topic, a word or a name.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP_MS = 7 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export type Log = (what: string, detail?: Record<string, string | number>) => void;

export function openLog(base: string): Log {
  const folder = join(base, "log");
  const file = join(folder, "link.log");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let cleaned = 0;
  return (what, detail) => {
    if (Date.now() - cleaned > DAY_MS) {
      cleaned = Date.now();
      removeOld(file);
    }
    const line = JSON.stringify({ at: Date.now(), what, ...detail });
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  };
}

function removeOld(file: string): void {
  if (!existsSync(file)) return;
  const kept = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      try {
        return JSON.parse(line).at > Date.now() - KEEP_MS;
      } catch {
        return false;
      }
    });
  writeFileSync(file, kept.map((line) => `${line}\n`).join(""), { mode: 0o600 });
}
