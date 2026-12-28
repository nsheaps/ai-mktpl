// Tells whether a process id still belongs to the process it was noted for. The system gives ids out again,
// after a restart of the Mac even soon, so the id alone must never be enough to end something.
import { spawnSync } from "node:child_process";
import { ownEnv } from "../session/env";

/** The system tells the start in whole seconds, and on Linux it can differ by one from call to call. */
const SAME_START_MS = 1000;
/** `ps` answers in a few milliseconds. The hub stands still while it waits, so it must never wait for long. */
const PS_MS = 500;

export interface Noted {
  pid: number;
  /** When the process was started, as the system says. Missing: it could not be read. */
  started?: number;
}

/** When this process was started, in whole seconds rounded down. Nothing if there is none, if it has ended, or if that can't be read. */
export function startOf(pid: number, ms = PS_MS): number | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
  const { status, stdout } = spawnSync(
    "ps",
    ["-o", "stat=", "-o", "lstart=", "-p", String(pid)],
    // The time must read the same whatever the language and the time zone of the session that started the hub.
    {
      encoding: "utf8",
      env: { ...ownEnv(), LC_ALL: "C", TZ: "UTC" },
      timeout: Math.ceil(ms),
      killSignal: "SIGKILL",
    },
  );
  const [state, ...time] = (stdout ?? "").trim().split(/\s+/);
  if (status !== 0 || !state || state.startsWith("Z")) return undefined;
  const started = Date.parse(`${time.join(" ")} UTC`);
  return Number.isNaN(started) ? undefined : started;
}

const exists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
};

/** `unknown`: something runs with this id, and it is not certain that it is the same. */
export function look({ pid, started }: Noted): "same" | "gone" | "unknown" {
  if (!Number.isSafeInteger(pid) || pid <= 1 || !exists(pid)) return "gone";
  const now = startOf(pid);
  if (now === undefined) return exists(pid) ? "unknown" : "gone";
  return started !== undefined && Math.abs(now - started) <= SAME_START_MS ? "same" : "unknown";
}
