/**
 * The code for the user's other computer, from a command that they have set, such as their password manager's.
 * Nothing that it prints gets into an answer, a log or an error.
 */
import { readCode } from "../hub/computer-code.ts";

/** Long enough to put a finger on a sensor. */
const WAITS_MS = 120_000;

export async function codeFrom(command: string, ms = WAITS_MS) {
  const child = Bun.spawn(["/bin/sh", "-c", command], {
    env: process.env, // as it is now; without this, Bun hands on what the process began with
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: ms,
  });
  const printed = await new Response(child.stdout).text();
  if ((await child.exited) !== 0)
    throw new Error(
      "NOT CONNECTED: the command for the code failed, or took longer than two minutes.",
    );
  const read = readCode(printed);
  if (!read) throw new Error("NOT CONNECTED: the command for the code printed nothing.");
  return read;
}
