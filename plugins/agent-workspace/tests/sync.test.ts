/**
 * Tests for the workspace-sync feature.
 *
 * All tests use throwaway temporary git repos. No real checkout is ever used.
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { poll, initialState, type PollConfig, type PollState } from "../src/sync/poll.ts";
import { tryLock, unlock, _setFlockUnavailable } from "../src/sync/lock.ts";

/** Create a unique temp directory. */
function mkTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ws-sync-test-"));
}

/** Run git in a directory, throw on failure. */
async function run(args: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const exit = await proc.exited;
  const stdout = await new Response(proc.stdout).text();
  if (exit !== 0) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`git ${args.join(" ")} failed (exit ${exit}) in ${cwd}: ${stderr}`);
  }
  return stdout.trim();
}

interface TestRepo {
  bare: string;
  clone: string;
  tmp: string;
  cleanup: () => void;
}

/** Set up a bare origin + clone with one initial commit. */
async function setupTestRepo(): Promise<TestRepo> {
  const tmp = mkTmpDir();
  const bare = path.join(tmp, "origin.git");
  const clone = path.join(tmp, "clone");

  await run(["init", "--bare", "-b", "main", bare], tmp);
  await run(["clone", bare, clone], tmp);
  await run(["config", "user.email", "test@example.com"], clone);
  await run(["config", "user.name", "Test"], clone);
  // Ensure the local branch is named "main"
  await run(["checkout", "-b", "main"], clone).catch(() => {});

  fs.writeFileSync(path.join(clone, "file.txt"), "initial\n");
  await run(["add", "file.txt"], clone);
  await run(["commit", "-m", "initial commit"], clone);
  await run(["push", "-u", "origin", "main"], clone);

  // Set origin/HEAD so defaultBranch() works
  await run(["symbolic-ref", "HEAD", "refs/heads/main"], bare);

  return {
    bare,
    clone,
    tmp,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

/** Push N commits to origin from a separate temporary clone. */
async function pushCommits(
  bare: string,
  subjects: string[],
  fileMap?: Record<string, string>,
): Promise<void> {
  const tmp = mkTmpDir();
  const pusher = path.join(tmp, "pusher");
  await run(["clone", bare, pusher], tmp);
  await run(["config", "user.email", "test@example.com"], pusher);
  await run(["config", "user.name", "Test"], pusher);
  // Ensure we're on main
  await run(["checkout", "main"], pusher).catch(() => {});

  for (let i = 0; i < subjects.length; i++) {
    const fname = fileMap ? Object.keys(fileMap)[i % Object.keys(fileMap).length] : `file-${i}.txt`;
    const content = fileMap
      ? Object.values(fileMap)[i % Object.values(fileMap).length]
      : `content-${i}\n`;
    const fullPath = path.join(pusher, fname as string);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, `${content}-${i}-${Date.now()}-${Math.random()}`);
    await run(["add", "."], pusher);
    await run(["commit", "-m", subjects[i] as string], pusher);
  }

  await run(["push", "origin", "main"], pusher);
  fs.rmSync(tmp, { recursive: true, force: true });
}

function makeConfig(clone: string, overrides?: Partial<PollConfig>): PollConfig {
  return {
    cwd: clone,
    timeoutMs: 10_000,
    maxSubjects: 5,
    holdMs: 0,
    ...overrides,
  };
}

describe("workspace-sync poll", () => {
  let repo: TestRepo;

  beforeEach(async () => {
    repo = await setupTestRepo();
  });

  afterEach(() => {
    repo.cleanup();
  });

  test("1. clean fast-forward produces summary with subjects and file counts", async () => {
    await pushCommits(repo.bare, ["feat: add widget", "fix: broken import"], {
      "src/widget.ts": "widget",
      "src/import.ts": "import",
    });

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    const line = result.lines[0];
    expect(line).toContain("[agent-workspace]");
    expect(line).toContain("2 new commits on main");
    expect(line).toContain("feat: add widget");
    expect(line).toContain("fix: broken import");
    expect(line).toContain("Changed");
  });

  test("2. dirty checkout -- not pulled, one blocked line", async () => {
    await pushCommits(repo.bare, ["feat: new thing"]);

    fs.writeFileSync(path.join(repo.clone, "file.txt"), "dirty\n");
    await run(["add", "file.txt"], repo.clone);

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toContain("not pulled: uncommitted or untracked changes");
    expect(result.lines[0]).toContain("1 new commit");
  });

  test("2b. untracked file -- not pulled, one blocked line", async () => {
    await pushCommits(repo.bare, ["feat: untracked blocker"]);

    // Create an untracked file (not staged, not committed)
    fs.writeFileSync(path.join(repo.clone, "untracked-new.txt"), "untracked\n");

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toContain("not pulled: uncommitted or untracked changes");
    expect(result.lines[0]).toContain("1 new commit");
  });

  test("3. not on default branch -- not pulled, one blocked line", async () => {
    await run(["checkout", "-b", "feature"], repo.clone);
    await pushCommits(repo.bare, ["feat: on main"]);

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toContain("not pulled: not on main");
    expect(result.lines[0]).toContain("on feature");
  });

  test("4. diverged local commits -- not pulled", async () => {
    fs.writeFileSync(path.join(repo.clone, "local.txt"), "local\n");
    await run(["add", "local.txt"], repo.clone);
    await run(["commit", "-m", "local diverge"], repo.clone);
    await pushCommits(repo.bare, ["feat: remote change"]);

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toContain("not pulled");
    expect(result.lines[0]).toContain("diverge");
  });

  test("5. no new commits -- no output", async () => {
    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(0);
  });

  test("6. same range not repeated -- second poll produces no output", async () => {
    await pushCommits(repo.bare, ["feat: once"]);

    const config = makeConfig(repo.clone);
    const r1 = await poll(config, initialState());
    expect(r1.lines.length).toBe(1);

    const r2 = await poll(config, r1.state);
    expect(r2.lines.length).toBe(0);
  });

  test("7. ff-only failure (truly diverged) -- not pulled", async () => {
    fs.writeFileSync(path.join(repo.clone, "local.txt"), "local\n");
    await run(["add", "local.txt"], repo.clone);
    await run(["commit", "-m", "local only"], repo.clone);
    await pushCommits(repo.bare, ["remote only"]);

    const config = makeConfig(repo.clone);
    const result = await poll(config, initialState());

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toContain("not pulled");
  });

  test("8. blocked state dedup: several polls with unchanged block = one line", async () => {
    await pushCommits(repo.bare, ["feat: blocked"]);
    fs.writeFileSync(path.join(repo.clone, "file.txt"), "dirty\n");
    await run(["add", "file.txt"], repo.clone);

    const config = makeConfig(repo.clone);
    const r1 = await poll(config, initialState());
    expect(r1.lines.length).toBe(1);
    expect(r1.lines[0]).toContain("uncommitted or untracked changes");

    const r2 = await poll(config, r1.state);
    expect(r2.lines.length).toBe(0);

    const r3 = await poll(config, r2.state);
    expect(r3.lines.length).toBe(0);
  });

  test("9. new remote commit on blocked state gives new line", async () => {
    await pushCommits(repo.bare, ["feat: first"]);
    fs.writeFileSync(path.join(repo.clone, "file.txt"), "dirty\n");
    await run(["add", "file.txt"], repo.clone);

    const config = makeConfig(repo.clone);
    const r1 = await poll(config, initialState());
    expect(r1.lines.length).toBe(1);

    await pushCommits(repo.bare, ["feat: second"]);
    const r2 = await poll(config, r1.state);
    expect(r2.lines.length).toBe(1);
    expect(r2.lines[0]).toContain("2 new commit");
  });

  test("10. changed reason on blocked state gives new line", async () => {
    await pushCommits(repo.bare, ["feat: change"]);

    fs.writeFileSync(path.join(repo.clone, "file.txt"), "dirty\n");
    await run(["add", "file.txt"], repo.clone);

    const config = makeConfig(repo.clone);
    const r1 = await poll(config, initialState());
    expect(r1.lines.length).toBe(1);
    expect(r1.lines[0]).toContain("uncommitted or untracked changes");

    await run(["checkout", "--", "file.txt"], repo.clone);
    await run(["checkout", "-b", "other"], repo.clone);

    const r2 = await poll(config, r1.state);
    expect(r2.lines.length).toBe(1);
    expect(r2.lines[0]).toContain("not on main");
  });

  test("11. two monitors on one checkout: one merge, both see summary", async () => {
    await pushCommits(repo.bare, ["feat: shared pull"]);

    // Capture the HEAD before the pull
    const oldHead = await run(["rev-parse", "HEAD"], repo.clone);

    const config = makeConfig(repo.clone);

    // Monitor A polls and pulls
    const stateA = initialState();
    const rA = await poll(config, stateA);
    expect(rA.lines.length).toBe(1);
    expect(rA.lines[0]).toContain("1 new commit");

    // Monitor B was started at the same time -- its lastSeenHead is the old HEAD
    const stateB: PollState = {
      lastSeenHead: oldHead,
      lastBlockedReport: null,
      reportedGitLocks: new Set(),
      flockUnavailableReported: false,
    };

    // B polls -- HEAD has moved, remote == local (A already pulled)
    // B should detect the change and report it
    const rB = await poll(config, stateB);
    expect(rB.lines.length).toBe(1);
    expect(rB.lines[0]).toContain("1 new commit");
  });

  test("12. git index.lock present: skip, report once, leave in place", async () => {
    await pushCommits(repo.bare, ["feat: locked"]);

    const dotGit = await run(["rev-parse", "--git-dir"], repo.clone);
    const dotGitAbs = path.isAbsolute(dotGit) ? dotGit : path.resolve(repo.clone, dotGit);
    const indexLock = path.join(dotGitAbs, "index.lock");
    fs.writeFileSync(indexLock, "fake lock\n");

    const config = makeConfig(repo.clone);
    const r1 = await poll(config, initialState());

    expect(r1.lines.length).toBe(1);
    expect(r1.lines[0]).toContain("git lock");
    expect(r1.lines[0]).toContain("index.lock");

    // Second poll: should NOT repeat
    const r2 = await poll(config, r1.state);
    expect(r2.lines.length).toBe(0);

    // Lock file should still exist (never removed)
    expect(fs.existsSync(indexLock)).toBe(true);

    // Remove lock, next poll should work normally
    fs.unlinkSync(indexLock);
    const r3 = await poll(config, r2.state);
    expect(r3.lines.length).toBe(1);
    expect(r3.lines[0]).toContain("1 new commit");
  });

  test("13. flock released on close: simulates kill -9 recovery", async () => {
    const dotGit = await run(["rev-parse", "--git-dir"], repo.clone);
    const dotGitAbs = path.isAbsolute(dotGit) ? dotGit : path.resolve(repo.clone, dotGit);
    const lockPath = path.join(dotGitAbs, "agent-workspace-sync.lock");

    // Watcher A acquires lock
    const lockA = tryLock(lockPath);
    expect(lockA).not.toBeNull();

    // Watcher B cannot acquire
    expect(tryLock(lockPath)).toBeNull();

    // Simulate kill -9: OS closes fd, releasing flock
    unlock(lockA!);

    // Watcher B can now acquire
    const lockB = tryLock(lockPath);
    expect(lockB).not.toBeNull();
    unlock(lockB!);
  });

  test("13b. lock holder with holdMs: other monitor waits, then sees pulled commits", async () => {
    await pushCommits(repo.bare, ["feat: held lock"]);
    const oldHead = await run(["rev-parse", "HEAD"], repo.clone);

    // A polls with hold (simulating slow critical section)
    const configHold = makeConfig(repo.clone, { holdMs: 200 });
    const promiseA = poll(configHold, initialState());

    // Give A time to acquire lock and start merge
    await Bun.sleep(50);

    // B polls while A holds lock
    const config = makeConfig(repo.clone);
    const stateB: PollState = {
      lastSeenHead: oldHead,
      lastBlockedReport: null,
      reportedGitLocks: new Set(),
      flockUnavailableReported: false,
    };

    // B might or might not see anything yet (depends on timing)
    // The important thing: no errors
    await poll(config, stateB);

    // A finishes
    const rA = await promiseA;
    expect(rA.lines.length).toBe(1);
    expect(rA.lines[0]).toContain("1 new commit");

    // B polls again after A released lock
    // B's lastSeenHead is oldHead, HEAD has moved
    const stateBAfter: PollState = {
      lastSeenHead: oldHead,
      lastBlockedReport: null,
      reportedGitLocks: new Set(),
      flockUnavailableReported: false,
    };
    const rB2 = await poll(config, stateBAfter);
    expect(rB2.lines.length).toBe(1);
    expect(rB2.lines[0]).toContain("1 new commit");
  });

  test("two monitors: no stderr/lock errors in output", async () => {
    await pushCommits(repo.bare, ["feat: dual test"]);

    const config = makeConfig(repo.clone);
    const stateA = initialState();
    const stateB = initialState();

    // Run both simultaneously
    const [rA, rB] = await Promise.all([poll(config, stateA), poll(config, stateB)]);

    // Combined: at least one should have the summary, neither should error
    const allLines = [...rA.lines, ...rB.lines];
    for (const line of allLines) {
      expect(line).not.toContain("error");
      expect(line).not.toContain("fatal");
      expect(line).not.toContain("lock");
    }

    // At least one monitor should report the commit
    const summaryLines = allLines.filter((l) => l.includes("new commit"));
    expect(summaryLines.length).toBeGreaterThanOrEqual(1);
  });

  test("S1. flock unavailable: prints one warning, skips quietly after", async () => {
    await pushCommits(repo.bare, ["feat: no flock"]);

    // Simulate flock being unavailable
    _setFlockUnavailable(true);
    try {
      const config = makeConfig(repo.clone);
      const r1 = await poll(config, initialState());

      // Should print the unavailable warning
      expect(r1.lines.length).toBe(1);
      expect(r1.lines[0]).toContain("sync paused: no file lock available");

      // Second poll: should NOT repeat the warning
      const r2 = await poll(config, r1.state);
      expect(r2.lines.length).toBe(0);

      // Third poll: still silent
      const r3 = await poll(config, r2.state);
      expect(r3.lines.length).toBe(0);
    } finally {
      _setFlockUnavailable(false);
    }
  });
});

describe("workspace-sync monitor integration", () => {
  test("14. real monitor entry with tiny interval produces output", async () => {
    const repo = await setupTestRepo();
    try {
      await pushCommits(repo.bare, ["feat: monitor test"]);

      // Write monitor output to a temp file so we can read it reliably
      const outFile = path.join(repo.tmp, "monitor-stdout.txt");
      const outFd = fs.openSync(outFile, "w");
      const errFile = path.join(repo.tmp, "monitor-stderr.txt");
      const errFd = fs.openSync(errFile, "w");

      const proc = Bun.spawn(["bun", path.resolve(import.meta.dir, "../src/sync/monitor.ts")], {
        cwd: repo.clone,
        stdout: outFd,
        stderr: errFd,
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: repo.clone,
          AGENT_WORKSPACE_SYNC_INTERVAL_MS: "500",
          AGENT_WORKSPACE_SYNC_INITIAL_DELAY_MS: "100",
          AGENT_WORKSPACE_SYNC_TIMEOUT_MS: "10000",
        },
      });

      // Wait for output to appear
      const deadline = Date.now() + 15_000;
      let output = "";
      while (Date.now() < deadline) {
        await Bun.sleep(300);
        output = fs.readFileSync(outFile, "utf-8");
        if (output.includes("[agent-workspace]")) break;
      }

      proc.kill();
      await proc.exited;
      fs.closeSync(outFd);
      fs.closeSync(errFd);

      if (!output) {
        const stderr = fs.readFileSync(errFile, "utf-8");
        throw new Error(`Monitor produced no output. stderr: ${stderr}`);
      }

      expect(output).toContain("[agent-workspace]");
      expect(output).toContain("1 new commit");
      expect(output).toContain("feat: monitor test");
    } finally {
      repo.cleanup();
    }
  }, 20_000);

  test("15. SIGKILL watcher holding lock: next watcher pulls; leftover index.lock stays", async () => {
    const repo = await setupTestRepo();
    try {
      await pushCommits(repo.bare, ["feat: kill test"]);

      const dotGit = await run(["rev-parse", "--git-dir"], repo.clone);
      const dotGitAbs = path.isAbsolute(dotGit) ? dotGit : path.resolve(repo.clone, dotGit);
      const indexLockPath = path.join(dotGitAbs, "index.lock");
      const syncLockPath = path.join(dotGitAbs, "agent-workspace-sync.lock");

      // Start lock-holder that takes flock + creates fake index.lock
      const holderOut = path.join(repo.tmp, "holder-stdout.txt");
      const holderOutFd = fs.openSync(holderOut, "w");
      const holder = Bun.spawn(
        ["bun", path.resolve(import.meta.dir, "lock-holder.ts"), repo.clone],
        {
          stdout: holderOutFd,
          stderr: "pipe",
          env: {
            ...process.env,
            HOLD_MS: "30000",
            CREATE_INDEX_LOCK: "1",
          },
        },
      );

      // Wait for "LOCKED" signal
      const lockDeadline = Date.now() + 10_000;
      while (Date.now() < lockDeadline) {
        await Bun.sleep(100);
        const out = fs.readFileSync(holderOut, "utf-8");
        if (out.includes("LOCKED")) break;
      }

      // Verify the lock files exist
      expect(fs.existsSync(syncLockPath)).toBe(true);
      expect(fs.existsSync(indexLockPath)).toBe(true);

      // SIGKILL the holder (simulates crash during git merge)
      holder.kill(9);
      await holder.exited;
      fs.closeSync(holderOutFd);

      // The flock is released by the OS (fd closed on death).
      // The index.lock stays (we never remove git locks).
      expect(fs.existsSync(indexLockPath)).toBe(true);

      // Start a second watcher (real monitor) on the same checkout.
      // Because index.lock exists, it should report the git lock once
      // but NOT pull, and NOT remove the lock.
      const outFile2 = path.join(repo.tmp, "watcher2-stdout.txt");
      const outFd2 = fs.openSync(outFile2, "w");
      const watcher2 = Bun.spawn(["bun", path.resolve(import.meta.dir, "../src/sync/monitor.ts")], {
        cwd: repo.clone,
        stdout: outFd2,
        stderr: "pipe",
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: repo.clone,
          AGENT_WORKSPACE_SYNC_INTERVAL_MS: "500",
          AGENT_WORKSPACE_SYNC_INITIAL_DELAY_MS: "100",
          AGENT_WORKSPACE_SYNC_TIMEOUT_MS: "10000",
        },
      });

      // Wait for output
      const deadline2 = Date.now() + 10_000;
      let output2 = "";
      while (Date.now() < deadline2) {
        await Bun.sleep(300);
        output2 = fs.readFileSync(outFile2, "utf-8");
        if (output2.includes("[agent-workspace]")) break;
      }

      watcher2.kill();
      await watcher2.exited;
      fs.closeSync(outFd2);

      // Should report the git lock
      expect(output2).toContain("git lock");
      expect(output2).toContain("index.lock");

      // index.lock must still exist (never removed)
      expect(fs.existsSync(indexLockPath)).toBe(true);

      // The git lock line should appear exactly once (dedup)
      const gitLockLines = output2.split("\n").filter((l) => l.includes("git lock"));
      expect(gitLockLines.length).toBe(1);

      // Now remove the index.lock (simulating user intervention) and verify
      // a fresh watcher can pull
      fs.unlinkSync(indexLockPath);

      const outFile3 = path.join(repo.tmp, "watcher3-stdout.txt");
      const outFd3 = fs.openSync(outFile3, "w");
      const watcher3 = Bun.spawn(["bun", path.resolve(import.meta.dir, "../src/sync/monitor.ts")], {
        cwd: repo.clone,
        stdout: outFd3,
        stderr: "pipe",
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: repo.clone,
          AGENT_WORKSPACE_SYNC_INTERVAL_MS: "500",
          AGENT_WORKSPACE_SYNC_INITIAL_DELAY_MS: "100",
          AGENT_WORKSPACE_SYNC_TIMEOUT_MS: "10000",
        },
      });

      const deadline3 = Date.now() + 10_000;
      let output3 = "";
      while (Date.now() < deadline3) {
        await Bun.sleep(300);
        output3 = fs.readFileSync(outFile3, "utf-8");
        if (output3.includes("new commit")) break;
      }

      watcher3.kill();
      await watcher3.exited;
      fs.closeSync(outFd3);

      // After index.lock removed, should pull successfully
      expect(output3).toContain("[agent-workspace]");
      expect(output3).toContain("1 new commit");
      expect(output3).toContain("feat: kill test");
    } finally {
      repo.cleanup();
    }
  }, 30_000);

  test("monitor exits cleanly when AGENT_WORKSPACE_SYNC=0", async () => {
    const repo = await setupTestRepo();
    try {
      const proc = Bun.spawn(["bun", path.resolve(import.meta.dir, "../src/sync/monitor.ts")], {
        cwd: repo.clone,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: repo.clone,
          AGENT_WORKSPACE_SYNC: "0",
        },
      });

      const exit = await proc.exited;
      expect(exit).toBe(0);
    } finally {
      repo.cleanup();
    }
  });
});
