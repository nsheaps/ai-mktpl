// The code for the user's other computer, from an entry in 1Password that both computers can read.
// Only read: nothing here makes or changes an entry. The password is only in the memory of the hub. Neither it nor
// anything that `op` prints gets into a file, a log, an error or an answer.
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { hkdfSync } from "node:crypto";
import { existsSync } from "node:fs";
import type { Readable } from "node:stream";

/** `op://vault/entry/field`. A password that somebody puts here by mistake doesn't look like that. */
export const REFERENCE = /^op:\/\/[^/\s\p{Cc}][^/\p{Cc}]*\/[^/\p{Cc}]+\/[^\p{Cc}]*[^/\s\p{Cc}]$/u;
/** Long enough to put a finger on the sensor. */
const WAITS_MS = 120_000;
const TOKEN = "OP_SERVICE_ACCOUNT_TOKEN";
/** The hub's PATH can lack it. */
const PLACES = ["/opt/homebrew/bin/op", "/usr/local/bin/op"];
/** What `op` gets to see. A token only if the user wants it used: without one 1Password asks for the finger. */
const PASSED = [
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "PATH",
  "LANG",
  "OP_ACCOUNT",
  "XDG_CONFIG_HOME",
];
const SHORTEST = 20;
const DIFFERENT = 10;

export type Why = keyof typeof WHY;
export const WHY = {
  "op-missing": "1Password's program `op` isn't installed on this computer.",
  "op-no-token": "agent-comms on this computer was started without 1Password's service token.",
  "op-signed-out": "1Password isn't signed in for `op` on this computer.",
  "op-refused": "1Password was locked, or the question was refused.",
  "op-no-entry": "1Password has no such entry, or this account can't see it.",
  "op-late": "1Password didn't answer within two minutes.",
  "op-failed": "1Password gave an error that agent-comms doesn't know.",
  "op-weak": `The password in 1Password is too weak: it needs at least ${SHORTEST} characters, ${DIFFERENT} of them different.`,
};
export const AGAIN = " It is only asked again when a session calls comms_other_computer.";

export interface OnePassword {
  /** In place of those in `PLACES`; for tests. */
  program?: string;
  token?: string;
  waitsMs?: number;
}

/** Takes the token out of the environment, so that no other program that the hub starts gets it. */
export function takeToken(): string | undefined {
  const token = process.env[TOKEN];
  delete process.env[TOKEN];
  return token;
}

/** Anybody can listen at the meeting point and try passwords at home, so a weak one is refused. */
export function codeFrom(password: string): string | undefined {
  if ([...password].length < SHORTEST || new Set(password).size < DIFFERENT) return undefined;
  // The link reads a code without case and signs, which would make this one weaker.
  return Buffer.from(hkdfSync("sha256", password, "", "agent-comms-computers/1", 32)).toString(
    "hex",
  );
}

/** By what `op` says, which isn't passed on. */
function whyOf(said: string): Why {
  if (
    /isn't an? (item|vault)|not found|no item|could not (find|resolve)|does ?n[o']t (exist|have)/i.test(
      said,
    )
  )
    return "op-no-entry";
  if (/dismiss|denied|cancel|authoriz|locked|biometric/i.test(said)) return "op-refused";
  if (/signed? ?in|no account|session expired/i.test(said)) return "op-signed-out";
  return "op-failed";
}

/** One question to 1Password, and one answer. It never throws. */
export function read(
  reference: string,
  withToken: boolean,
  { program, token, waitsMs = WAITS_MS }: OnePassword,
): Promise<{ code: string } | { why: Why }> {
  const op = program ?? PLACES.find((path) => existsSync(path)) ?? Bun.which("op");
  if (!op) return Promise.resolve({ why: "op-missing" });
  if (withToken && !token) return Promise.resolve({ why: "op-no-token" });
  const env: Record<string, string> = {};
  for (const name of PASSED) if (process.env[name]) env[name] = process.env[name] as string;
  if (withToken) env[TOKEN] = token as string;
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(op, ["read", "--no-newline", reference], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      // Bun throws at once for a program that can't run.
      return resolve({ why: "op-failed" });
    }
    const kill = () => void child.kill("SIGKILL");
    const done = (result: { code: string } | { why: Why }) => {
      clearTimeout(timer);
      process.off("exit", kill);
      resolve(result);
    };
    const timer = setTimeout(() => {
      kill();
      done({ why: "op-late" });
    }, waitsMs);
    process.once("exit", kill);
    let [password, said] = ["", ""];
    child.stdout.setEncoding("utf8").on("data", (part) => (password += part));
    child.stderr.setEncoding("utf8").on("data", (part) => (said += part));
    child.on("error", () => done({ why: "op-missing" }));
    child.on("close", (exit) => {
      if (exit !== 0) return done({ why: whyOf(said) });
      const code = codeFrom(password.replace(/\r?\n$/, ""));
      done(code ? { code } : { why: "op-weak" });
    });
  });
}
