// One hub per user account: a lock that the system releases when the process ends, however it ends.
// Bun and Node have no function for it, so the C library's flock(2) is called.
import { dlopen, FFIType } from "bun:ffi";
import { closeSync, openSync } from "node:fs";

const EXCLUSIVE = 2;
const DONT_WAIT = 4;

const { symbols } = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});

/** Returns whether this process has the lock now. It keeps it until it ends. */
export function lock(path: string): boolean {
  const file = openSync(path, "a", 0o600);
  if (symbols.flock(file, EXCLUSIVE | DONT_WAIT) === 0) return true;
  closeSync(file);
  return false;
}
