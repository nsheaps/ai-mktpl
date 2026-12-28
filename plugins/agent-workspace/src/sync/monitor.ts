/**
 * Monitor entry point for workspace-sync.
 *
 * Claude Code runs this as a persistent background process via monitors.json.
 * Each line printed to stdout becomes a session notification.
 *
 * Environment variables:
 *   AGENT_WORKSPACE_SYNC=0           Disable entirely (default: enabled)
 *   AGENT_WORKSPACE_SYNC_INTERVAL_MS Poll interval in ms (default: 300000 = 5 min)
 *   AGENT_WORKSPACE_SYNC_TIMEOUT_MS  Git command timeout in ms (default: 30000 = 30s)
 *   AGENT_WORKSPACE_SYNC_MAX_SUBJECTS Max commit subjects in summary (default: 5)
 *   AGENT_WORKSPACE_SYNC_HOLD_MS     Hold lock after merge, for testing (default: 0)
 *   AGENT_WORKSPACE_SYNC_INITIAL_DELAY_MS  Delay before first check (default: 5000)
 *
 * Ref: https://code.claude.com/docs/en/plugins-reference#monitors
 */

import { isGitRepo, hasOrigin } from "./git.ts";
import { poll, initialState, type PollConfig } from "./poll.ts";

const disabled = process.env.AGENT_WORKSPACE_SYNC === "0";
if (disabled) {
  // Exit cleanly -- monitor won't produce output
  process.exit(0);
}

const intervalMs = Number(process.env.AGENT_WORKSPACE_SYNC_INTERVAL_MS) || 300_000;
const timeoutMs = Number(process.env.AGENT_WORKSPACE_SYNC_TIMEOUT_MS) || 30_000;
const maxSubjects = Number(process.env.AGENT_WORKSPACE_SYNC_MAX_SUBJECTS) || 5;
const holdMs = Number(process.env.AGENT_WORKSPACE_SYNC_HOLD_MS) || 0;
const initialDelayMs = Number(process.env.AGENT_WORKSPACE_SYNC_INITIAL_DELAY_MS) || 5_000;

const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();

const config: PollConfig = { cwd, timeoutMs, maxSubjects, holdMs };

async function run(): Promise<void> {
  const gitOpts = { cwd, timeoutMs };

  // Pre-check: is this a git repo with an origin?
  const isRepo = await isGitRepo(gitOpts);
  if (!isRepo) process.exit(0);

  const hasRemote = await hasOrigin(gitOpts);
  if (!hasRemote) process.exit(0);

  // Initial delay before first check
  await Bun.sleep(initialDelayMs);

  let state = initialState();

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const result = await poll(config, state);
      state = result.state;

      for (const line of result.lines) {
        // Each line becomes a separate notification
        process.stdout.write(line + "\n");
      }
    } catch {
      // Fail quietly -- never block the session
    }

    await Bun.sleep(intervalMs);
  }
}

run().catch(() => process.exit(1));
