import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownEnv } from "../session/env.ts";

/**
 * Ends the program and all it started when this process is gone, however it ended: its end of the
 * pipe closes then. Bash, because the sh of Linux has no process groups without a terminal. One that is frozen or doesn't listen is killed after 2 seconds.
 */
const WITH_PARENT = `set -m
"$@" </dev/null >/dev/null 2>&1 & child=$!
end() {
  kill -TERM -- "-$child" 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    kill -0 -- "-$child" 2>/dev/null || return
    sleep 0.1
  done
  kill -KILL -- "-$child" 2>/dev/null
}
trap 'end; exit' TERM INT
read -r _
end`;

/** A folder that only this account can open. */
export function privateFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "speech-"));
  chmodSync(folder, 0o700);
  return folder;
}

export const remove = (folder: string) => rmSync(folder, { recursive: true, force: true });

/** Runs a server as a child of this process. `stop` returns when it has ended. */
export function serve(command: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(["/bin/bash", "-c", WITH_PARENT, "bash", ...command], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
    cwd,
    env: { ...ownEnv(), ...env },
  });
  return async () => {
    child.stdin.end();
    await child.exited;
  };
}

/**
 * Asks a program on this Mac, never through a proxy: that would get the text, unencrypted. Bun knows no way to
 * say so for one request. It heeds `NO_PROXY` or `no_proxy`, whichever it finds, so adding to one isn't enough.
 * Speech asks nobody but this Mac, so it needs no proxy at all.
 */
export function askHere(url: string, init?: BunFetchRequestInit): Promise<Response> {
  for (const name of Object.keys(process.env))
    if (/^(https?|all)_proxy$/i.test(name)) delete process.env[name];
  return fetch(url, init);
}

export async function answers(ms: number, ask: () => Promise<unknown>): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50))
    if (
      await ask().then(
        () => true,
        () => false,
      )
    )
      return true;
  return false;
}
