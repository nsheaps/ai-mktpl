/**
 * Format commit range summaries for monitor output.
 */

import type { CommitInfo, DiffStat } from "./git.ts";

const PREFIX = "[agent-workspace]";

/**
 * Format a "pulled" summary when new commits were fast-forwarded.
 *
 * Example:
 * [agent-workspace] 3 new commits on main (abc1234..def5678):
 * - fix: broken import
 * - feat: add widget
 * - chore: bump deps
 * Changed 7 files (src/foo.ts, src/bar.ts, +5 more)
 */
export function formatPulled(
  branch: string,
  oldShortSha: string,
  newShortSha: string,
  commits: CommitInfo[],
  stat: DiffStat,
  maxSubjects: number,
): string {
  const count = commits.length;
  const lines: string[] = [];

  lines.push(
    `${PREFIX} ${count} new commit${count === 1 ? "" : "s"} on ${branch} (${oldShortSha}..${newShortSha}):`,
  );

  const shown = commits.slice(0, maxSubjects);
  for (const c of shown) {
    lines.push(`- ${c.subject}`);
  }
  if (commits.length > maxSubjects) {
    lines.push(`- ...and ${commits.length - maxSubjects} more`);
  }

  if (stat.filesChanged > 0) {
    const pathList = stat.topPaths.slice(0, 3).join(", ");
    const extra = stat.filesChanged - Math.min(stat.topPaths.length, 3);
    const pathSuffix = extra > 0 ? `, +${extra} more` : "";
    lines.push(`Changed ${stat.filesChanged} files (${pathList}${pathSuffix})`);
  }

  return lines.join("\n");
}

/**
 * Format a "not pulled" line when new commits exist but a safety gate blocks.
 *
 * Example:
 * [agent-workspace] main has 3 new commits; not pulled: uncommitted changes
 */
export function formatBlocked(branch: string, commitCount: number, reason: string): string {
  return `${PREFIX} ${branch} has ${commitCount} new commit${commitCount === 1 ? "" : "s"}; not pulled: ${reason}`;
}

/**
 * Format a git-lock-present warning.
 *
 * Example:
 * [agent-workspace] main not pulled: git lock .git/index.lock present
 */
export function formatGitLock(branch: string, lockPath: string): string {
  return `${PREFIX} ${branch} not pulled: git lock ${lockPath} present`;
}
