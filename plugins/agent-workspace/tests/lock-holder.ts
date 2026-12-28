/**
 * Test helper: acquires the workspace-sync flock lock, optionally creates
 * a fake .git/index.lock (simulating a killed `git merge`), then holds
 * the lock for HOLD_MS milliseconds before exiting.
 *
 * Usage:
 *   HOLD_MS=30000 CREATE_INDEX_LOCK=1 bun lock-holder.ts <repo-dir>
 *
 * Prints "LOCKED" to stdout once the lock is held, so the test knows
 * it can proceed with the kill.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { tryLock } from "../src/sync/lock.ts";
import { gitDir } from "../src/sync/git.ts";

const cwd = process.argv[2];
if (!cwd) {
  process.stderr.write("usage: lock-holder.ts <repo-dir>\n");
  process.exit(1);
}

const holdMs = Number(process.env.HOLD_MS) || 30_000;
const createIndexLock = process.env.CREATE_INDEX_LOCK === "1";

const dotGit = await gitDir({ cwd, timeoutMs: 5_000 });
if (!dotGit) {
  process.stderr.write("not a git repo\n");
  process.exit(1);
}

const dotGitAbs = path.isAbsolute(dotGit) ? dotGit : path.resolve(cwd, dotGit);
const syncLockPath = path.join(dotGitAbs, "agent-workspace-sync.lock");

const lock = tryLock(syncLockPath);
if (!lock) {
  process.stderr.write("could not acquire lock\n");
  process.exit(1);
}

// Optionally simulate a git merge in progress
if (createIndexLock) {
  fs.writeFileSync(path.join(dotGitAbs, "index.lock"), `pid=${process.pid}\n`);
}

// Signal that the lock is held
process.stdout.write("LOCKED\n");

// Hold the lock (the test will SIGKILL us during this sleep)
await Bun.sleep(holdMs);

// If we reach here (not killed), clean up
// In normal test flow we get killed before this
