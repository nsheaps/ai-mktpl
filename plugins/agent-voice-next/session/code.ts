/** The code of the call. It lives in memory only: not in a file, not in a log. */
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const cleanCode = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, "");
export const codeIsLongEnough = (code: string) => cleanCode(code).length >= 12;

/**
 * Three words of three to six letters, each followed by a digit, such as `blue5-fox3-six7`. Dashes, because an
 * address writes a space as a plus sign. Codes with spaces are the same ones: only letters and digits count.
 */
export function newCode(): string {
  const words = readFileSync(join(import.meta.dir, "words.txt"), "utf8")
    .split("\n")
    .filter((w) => /^[a-z]{3,6}$/.test(w));
  for (;;) {
    const code = [1, 2, 3].map(() => words[randomInt(words.length)]! + randomInt(10)).join("-");
    if (codeIsLongEnough(code)) return code;
  }
}

/** Runs the command from the setting, such as a password manager's. Its output is the code. */
export async function codeFromCommand(command: string, ms = 60_000): Promise<string> {
  const child = Bun.spawn(["/bin/sh", "-c", command], {
    env: process.env, // as it is now; without this, Bun hands on what the process began with
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: ms,
  });
  const code = (await new Response(child.stdout).text()).trim();
  if ((await child.exited) !== 0) throw new Error("The command for the code failed.");
  if (!codeIsLongEnough(code)) throw new Error("The command for the code gave no usable code.");
  return code;
}
