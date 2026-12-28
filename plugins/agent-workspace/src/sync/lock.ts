/**
 * OS-level file locking using flock(2) via Bun FFI.
 *
 * flock locks are automatically released when the process exits (even kill -9),
 * because the OS closes all file descriptors. This prevents stale locks from
 * dead processes.
 *
 * IMPORTANT: This lock is ONLY for the workspace-sync critical section.
 * Git's own lock files (.git/index.lock etc.) are NEVER touched.
 */

import { dlopen, FFIType, type Library } from "bun:ffi";
import * as fs from "node:fs";

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

/** Candidate library paths for flock(2). Tried in order. */
const LIB_CANDIDATES: string[] =
  process.platform === "darwin"
    ? ["/usr/lib/libSystem.B.dylib"]
    : [
        "libc.so.6", // glibc
        `libc.musl-${process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch}.so.1`, // musl
        "libc.so", // last resort
      ];

type LibC = Library<{ flock: { args: [FFIType.i32, FFIType.i32]; returns: FFIType.i32 } }>;

let libc: LibC | null = null;
/** Set to true once we know flock is unavailable on this platform. */
let flockUnavailable = false;

function getLibc(): LibC | null {
  if (libc) return libc;
  if (flockUnavailable) return null;

  for (const candidate of LIB_CANDIDATES) {
    try {
      libc = dlopen(candidate, {
        flock: {
          args: [FFIType.i32, FFIType.i32],
          returns: FFIType.i32,
        },
      });
      return libc;
    } catch {
      // try next candidate
    }
  }

  flockUnavailable = true;
  return null;
}

export interface Lock {
  fd: number;
  path: string;
}

/** Whether flock is available. Returns false after all candidates fail. */
export function isLockAvailable(): boolean {
  if (flockUnavailable) return false;
  return getLibc() !== null;
}

/**
 * Try to acquire an exclusive non-blocking flock on a file.
 * Returns the Lock handle if acquired, or null if:
 * - The lock is held by another process
 * - FFI/flock is unavailable on this platform
 * - Any other error occurs
 *
 * Never throws.
 */
export function tryLock(lockPath: string): Lock | null {
  try {
    const lib = getLibc();
    if (!lib) return null;

    const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_RDWR, 0o644);

    const result = lib.symbols.flock(fd, LOCK_EX | LOCK_NB);
    if (result !== 0) {
      fs.closeSync(fd);
      return null;
    }
    return { fd, path: lockPath };
  } catch {
    return null;
  }
}

/** Release the lock and close the file descriptor. Never throws. */
export function unlock(lock: Lock): void {
  try {
    const lib = getLibc();
    if (lib) lib.symbols.flock(lock.fd, LOCK_UN);
  } catch {
    // best effort
  }
  try {
    fs.closeSync(lock.fd);
  } catch {
    // best effort
  }
}

/**
 * For testing: force flock to appear unavailable.
 * Call with false to restore.
 */
export function _setFlockUnavailable(unavailable: boolean): void {
  flockUnavailable = unavailable;
  if (unavailable) libc = null;
}
