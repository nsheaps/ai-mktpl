/**
 * One poll cycle of the workspace-sync monitor.
 *
 * Pure logic: takes dependencies as arguments, returns lines to print (if any).
 * Does not print or loop -- that is the monitor's job.
 */

import * as path from "node:path";
import * as fs from "node:fs";
import type { GitOpts } from "./git.ts";
import {
  currentBranch,
  defaultBranch,
  diffStat,
  fetchOrigin,
  gitDir,
  isAncestor,
  isDirty,
  logRange,
  mergeFFOnly,
  revParse,
} from "./git.ts";
import { tryLock, unlock, isLockAvailable } from "./lock.ts";
import { formatBlocked, formatGitLock, formatPulled } from "./summary.ts";

export interface PollConfig {
  cwd: string;
  timeoutMs: number;
  maxSubjects: number;
  /** Milliseconds to hold the lock after merge, for testing. 0 in production. */
  holdMs: number;
}

export interface PollState {
  /** Last HEAD SHA this monitor instance observed. */
  lastSeenHead: string | null;
  /** Last blocked report (remote tip + reason) to avoid repeats. */
  lastBlockedReport: { remoteTip: string; reason: string } | null;
  /** Set of git lock paths already reported, to avoid repeats. */
  reportedGitLocks: Set<string>;
  /** Whether the flock-unavailable warning has been printed. */
  flockUnavailableReported: boolean;
}

export interface PollResult {
  lines: string[];
  state: PollState;
}

export function initialState(): PollState {
  return {
    lastSeenHead: null,
    lastBlockedReport: null,
    reportedGitLocks: new Set(),
    flockUnavailableReported: false,
  };
}

/** Known git lock file names to check before operating. */
const GIT_LOCK_FILES = ["index.lock", "HEAD.lock"];

function findGitLocks(dotGitDir: string): string[] {
  const found: string[] = [];
  for (const name of GIT_LOCK_FILES) {
    const full = path.join(dotGitDir, name);
    try {
      fs.accessSync(full, fs.constants.F_OK);
      found.push(full);
    } catch {
      // not present
    }
  }
  return found;
}

export async function poll(config: PollConfig, state: PollState): Promise<PollResult> {
  const gitOpts: GitOpts = { cwd: config.cwd, timeoutMs: config.timeoutMs };
  const lines: string[] = [];
  const newState: PollState = {
    lastSeenHead: state.lastSeenHead,
    lastBlockedReport: state.lastBlockedReport,
    reportedGitLocks: new Set(state.reportedGitLocks),
    flockUnavailableReported: state.flockUnavailableReported,
  };

  // Determine default branch
  const branch = await defaultBranch(gitOpts);
  const remoteRef = `origin/${branch}`;

  // Resolve .git dir for lock paths
  const dotGit = await gitDir(gitOpts);
  if (!dotGit) return { lines, state: newState };
  const dotGitAbs = path.isAbsolute(dotGit) ? dotGit : path.resolve(config.cwd, dotGit);

  // Check for git lock files -- skip if present, report once per lock
  const gitLocks = findGitLocks(dotGitAbs);
  if (gitLocks.length > 0) {
    for (const lockPath of gitLocks) {
      if (!state.reportedGitLocks.has(lockPath)) {
        lines.push(formatGitLock(branch, lockPath));
        newState.reportedGitLocks.add(lockPath);
      }
    }
    return { lines, state: newState };
  }
  // Clear reported git locks if none are present now
  if (state.reportedGitLocks.size > 0) {
    newState.reportedGitLocks = new Set();
  }

  // Check if flock is available on this platform
  if (!isLockAvailable()) {
    if (!state.flockUnavailableReported) {
      lines.push("[agent-workspace] sync paused: no file lock available on this system");
      newState.flockUnavailableReported = true;
    }
    return { lines, state: newState };
  }

  // Try to acquire our sync lock (flock-based, auto-releases on death)
  const syncLockPath = path.join(dotGitAbs, "agent-workspace-sync.lock");
  const lock = tryLock(syncLockPath);

  if (lock) {
    try {
      // We hold the lock -- do fetch + merge
      const fetched = await fetchOrigin(gitOpts);
      if (!fetched) return { lines, state: newState };

      const remoteSha = await revParse(remoteRef, gitOpts);
      if (!remoteSha) return { lines, state: newState };

      const localSha = await revParse("HEAD", gitOpts);
      if (!localSha) return { lines, state: newState };

      if (remoteSha === localSha) {
        // Up to date -- but if HEAD moved since we last looked, report the range
        if (state.lastSeenHead && localSha !== state.lastSeenHead) {
          const summary = await buildSummary(
            branch,
            state.lastSeenHead,
            localSha,
            config.maxSubjects,
            gitOpts,
          );
          if (summary) lines.push(summary);
        }
        newState.lastSeenHead = localSha;
        newState.lastBlockedReport = null;
        return { lines, state: newState };
      }

      // New commits exist -- check safety gates
      const onBranch = await currentBranch(gitOpts);
      if (onBranch !== branch) {
        const reason = `not on ${branch} (on ${onBranch ?? "detached HEAD"})`;
        const blocked = await blockedLine(
          state,
          newState,
          branch,
          remoteSha,
          localSha,
          reason,
          gitOpts,
        );
        if (blocked) lines.push(blocked);
        return { lines, state: newState };
      }

      const dirty = await isDirty(gitOpts);
      if (dirty) {
        const blocked = await blockedLine(
          state,
          newState,
          branch,
          remoteSha,
          localSha,
          "uncommitted or untracked changes",
          gitOpts,
        );
        if (blocked) lines.push(blocked);
        return { lines, state: newState };
      }

      const canFF = await isAncestor(localSha, remoteSha, gitOpts);
      if (!canFF) {
        const blocked = await blockedLine(
          state,
          newState,
          branch,
          remoteSha,
          localSha,
          "local commits diverge from origin",
          gitOpts,
        );
        if (blocked) lines.push(blocked);
        return { lines, state: newState };
      }

      // All clear -- fast-forward merge
      const oldSha = localSha;
      const merged = await mergeFFOnly(gitOpts);

      // Hold lock for testing if requested
      if (config.holdMs > 0) {
        await Bun.sleep(config.holdMs);
      }

      if (!merged) {
        const blocked = await blockedLine(
          state,
          newState,
          branch,
          remoteSha,
          localSha,
          "fast-forward merge failed",
          gitOpts,
        );
        if (blocked) lines.push(blocked);
        return { lines, state: newState };
      }

      // Merge succeeded
      const newHead = (await revParse("HEAD", gitOpts)) ?? remoteSha;
      if (oldSha !== newHead) {
        const summary = await buildSummary(branch, oldSha, newHead, config.maxSubjects, gitOpts);
        if (summary) lines.push(summary);
      }
      newState.lastSeenHead = newHead;
      newState.lastBlockedReport = null;
    } finally {
      unlock(lock);
    }
  } else {
    // Another process holds the sync lock -- skip the fetch+merge.
    // But check if HEAD moved since we last looked (another monitor pulled).
    await checkForExternalPull(state, newState, branch, config, gitOpts, lines);
  }

  return { lines, state: newState };
}

/**
 * When we cannot acquire the lock, check if HEAD moved (another monitor pulled).
 * If so, report the new commits once.
 */
async function checkForExternalPull(
  state: PollState,
  newState: PollState,
  branch: string,
  config: PollConfig,
  gitOpts: GitOpts,
  lines: string[],
): Promise<void> {
  const localSha = await revParse("HEAD", gitOpts);
  if (!localSha) return;

  if (state.lastSeenHead && localSha !== state.lastSeenHead) {
    const summary = await buildSummary(
      branch,
      state.lastSeenHead,
      localSha,
      config.maxSubjects,
      gitOpts,
    );
    if (summary) lines.push(summary);
    newState.lastSeenHead = localSha;
    newState.lastBlockedReport = null;
  } else if (!state.lastSeenHead) {
    newState.lastSeenHead = localSha;
  }
}

/** Build a pulled summary from a commit range. */
async function buildSummary(
  branch: string,
  oldSha: string,
  newSha: string,
  maxSubjects: number,
  gitOpts: GitOpts,
): Promise<string | null> {
  const commits = await logRange(oldSha, newSha, gitOpts);
  if (commits.length === 0) return null;
  const stat = await diffStat(oldSha, newSha, gitOpts);
  return formatPulled(branch, oldSha.slice(0, 7), newSha.slice(0, 7), commits, stat, maxSubjects);
}

/**
 * Generate a blocked-state line, but only if the state is new
 * (different remote tip or different reason from last report).
 * Returns null if this is a repeat.
 */
async function blockedLine(
  oldState: PollState,
  newState: PollState,
  branch: string,
  remoteTip: string,
  localSha: string,
  reason: string,
  gitOpts: GitOpts,
): Promise<string | null> {
  newState.lastSeenHead = localSha;

  // Deduplicate: same remote tip + same reason = silent
  if (
    oldState.lastBlockedReport &&
    oldState.lastBlockedReport.remoteTip === remoteTip &&
    oldState.lastBlockedReport.reason === reason
  ) {
    newState.lastBlockedReport = oldState.lastBlockedReport;
    return null;
  }

  newState.lastBlockedReport = { remoteTip, reason };

  const commits = await logRange(localSha, remoteTip, gitOpts);
  const count = Math.max(commits.length, 1);

  return formatBlocked(branch, count, reason);
}
