/**
 * Git shell helpers for workspace-sync.
 *
 * Every git command targets the working directory passed in (never a hardcoded path).
 * All commands have a configurable timeout. Only fast-forward operations are used.
 */

export interface GitOpts {
  cwd: string;
  timeoutMs: number;
}

/** Run a git command and return trimmed stdout, or null on any failure. */
export async function git(args: string[], opts: GitOpts): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });

    const timer = setTimeout(() => proc.kill(), opts.timeoutMs);
    const exit = await proc.exited;
    clearTimeout(timer);

    if (exit !== 0) return null;
    const out = await new Response(proc.stdout).text();
    return out.trim();
  } catch {
    return null;
  }
}

/** Check whether cwd is inside a git repository. */
export async function isGitRepo(opts: GitOpts): Promise<boolean> {
  const result = await git(["rev-parse", "--is-inside-work-tree"], opts);
  return result === "true";
}

/** Check whether a remote named "origin" exists. */
export async function hasOrigin(opts: GitOpts): Promise<boolean> {
  const result = await git(["remote", "get-url", "origin"], opts);
  return result !== null;
}

/**
 * Detect the default branch name from origin/HEAD.
 * Falls back to "main" if origin/HEAD is not set.
 */
export async function defaultBranch(opts: GitOpts): Promise<string> {
  const ref = await git(["symbolic-ref", "refs/remotes/origin/HEAD"], opts);
  if (ref) {
    const parts = ref.split("/");
    return parts[parts.length - 1] as string;
  }
  return "main";
}

/** Return the current branch name, or null if detached/bare. */
export async function currentBranch(opts: GitOpts): Promise<string | null> {
  return git(["symbolic-ref", "--short", "HEAD"], opts);
}

/** Return the full SHA of a ref, or null. */
export async function revParse(ref: string, opts: GitOpts): Promise<string | null> {
  return git(["rev-parse", ref], opts);
}

/** Check for uncommitted or untracked changes (staged, unstaged, or untracked; respects .gitignore). */
export async function isDirty(opts: GitOpts): Promise<boolean> {
  const result = await git(["status", "--porcelain", "-unormal"], opts);
  if (result === null) return true; // assume dirty on error
  return result.length > 0;
}

/** Fetch origin (quiet). Returns true on success. */
export async function fetchOrigin(opts: GitOpts): Promise<boolean> {
  const result = await git(["fetch", "--quiet", "origin"], opts);
  return result !== null;
}

/** Check if localRef is an ancestor of remoteRef (i.e. ff-only is possible). */
export async function isAncestor(
  localRef: string,
  remoteRef: string,
  opts: GitOpts,
): Promise<boolean> {
  const result = await git(["merge-base", "--is-ancestor", localRef, remoteRef], opts);
  return result !== null;
}

/** Fast-forward merge. Returns true on success. */
export async function mergeFFOnly(opts: GitOpts): Promise<boolean> {
  const result = await git(["merge", "--ff-only"], opts);
  return result !== null;
}

export interface CommitInfo {
  sha: string;
  shortSha: string;
  subject: string;
}

/** List commits in a range (old..new), newest first. */
export async function logRange(
  oldSha: string,
  newSha: string,
  opts: GitOpts,
): Promise<CommitInfo[]> {
  const raw = await git(["log", "--format=%H %h %s", `${oldSha}..${newSha}`], opts);
  if (!raw) return [];
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const firstSpace = line.indexOf(" ");
      const secondSpace = line.indexOf(" ", firstSpace + 1);
      return {
        sha: line.slice(0, firstSpace),
        shortSha: line.slice(firstSpace + 1, secondSpace),
        subject: line.slice(secondSpace + 1),
      };
    });
}

export interface DiffStat {
  filesChanged: number;
  topPaths: string[];
}

/** Get diff stat for a range. */
export async function diffStat(oldSha: string, newSha: string, opts: GitOpts): Promise<DiffStat> {
  const raw = await git(["diff", "--name-only", `${oldSha}..${newSha}`], opts);
  if (!raw) return { filesChanged: 0, topPaths: [] };
  const files = raw.split("\n").filter((f) => f.length > 0);
  return {
    filesChanged: files.length,
    topPaths: files.slice(0, 5),
  };
}

/** Return the .git directory path for this worktree. */
export async function gitDir(opts: GitOpts): Promise<string | null> {
  return git(["rev-parse", "--git-dir"], opts);
}
