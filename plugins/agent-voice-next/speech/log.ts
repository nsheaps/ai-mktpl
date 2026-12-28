import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP_MS = 7 * 24 * 3600 * 1000;

export type Note = (event: string, values?: Record<string, number | string>) => void;

/** Times, sizes and codes. Never pass words, sound or a code of a call in here. */
export function logger(folder: string, now: () => number = Date.now): Note {
  const file = join(folder, "log", "speech.log");
  mkdirSync(join(folder, "log"), { recursive: true, mode: 0o700 });
  try {
    const young = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => Date.parse(line.split(" ")[0]!) > now() - KEEP_MS);
    writeFileSync(file, young.map((line) => `${line}\n`).join(""), { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    // There is no log yet.
  }
  return (event, values = {}) => {
    const rest = Object.entries(values).map(([key, value]) => ` ${key}=${value}`);
    try {
      const line = `${new Date(now()).toISOString()} ${event}${rest.join("")}\n`;
      appendFileSync(file, line, { mode: 0o600 });
    } catch {
      // A full disk must not end the call.
    }
  };
}
