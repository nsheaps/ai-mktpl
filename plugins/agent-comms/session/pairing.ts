/**
 * The code for the user's other computer, from a command that they have set, such as their password manager's.
 * Nothing that it prints gets into an answer, a log or an error.
 */
import { hkdfSync } from "node:crypto";

/** Long enough to put a finger on a sensor. */
const WAITS_MS = 120_000;
const SHORTEST = 12;

export async function codeFrom(command: string, ms = WAITS_MS): Promise<string> {
  const child = Bun.spawn(["/bin/sh", "-c", command], {
    env: process.env, // as it is now; without this, Bun hands on what the process began with
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: ms,
  });
  const printed = (await new Response(child.stdout).text()).trim();
  if ((await child.exited) !== 0)
    throw new Error(
      "NOT CONNECTED: the command for the code failed, or took longer than two minutes.",
    );
  if (printed.replace(/[^\p{L}\p{N}]/gu, "").length < SHORTEST)
    throw new Error(
      `NOT CONNECTED: what the command for the code printed is too short. It needs ${SHORTEST} letters and digits.`,
    );
  // The connection reads a code without case and signs, which would make this one weaker.
  return Buffer.from(hkdfSync("sha256", printed, "", "agent-comms-computers/1", 32)).toString(
    "hex",
  );
}
