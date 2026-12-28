// Starts link and speech, starts them again after a crash, and ends them with the hub.
import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownEnv } from "../session/env";
import type { Log } from "./log";
import { look, type Noted, startOf } from "./started";

export type PartName = "link" | "speech";

/** Waiting times before each new start after a crash; the last one repeats. */
const AGAIN_MS = [1000, 2000, 4000, 10_000];
/** After so long without a crash the waiting times begin at the first again. */
const STABLE_MS = 60_000;
/** A part that hangs is asked to end first, and killed after so long. */
const END_MS = 3000;
/** When the hub ends, it waits so long for its parts before it kills them. */
const LAST_MS = 2000;
/** And so long at most until the killed ones are gone. */
const KILLED_MS = 1000;
/** A part that is running but has lost its connection gets this long to come back. */
const LOST_MS = 15_000;
/** A part that outlived the hub before gets this long to connect to the new one. */
const OLD_PART_MS = 5000;
/** A part ends with this number if starting it again changes nothing. Its last line says why. */
const CANT_START = 78;
/** Whoever opens a call waits so long at most to hear that the link can't start. */
const CANT_START_MS = 3000;
/** While a call is open, it is tried again after so long: nobody opens one then who would bring that about. */
const CANT_START_AGAIN_MS = 60_000;
/** After so many crashes in a row the link counts as one that can't start: nobody can join, and somebody has to say so. */
const MANY_CRASHES = 3;
/** Whoever opens a call waits so long at most while a link that has just crashed is started again. */
const CRASHING_MS = 6000;

interface Part {
  command: string[];
  child?: Bun.Subprocess;
  connected: boolean;
  crashes: number;
  startedAt: number;
  startAt: number;
  /** It hangs and was asked to end; then it is killed. */
  killAt?: number;
  /** When it lost its connection. Not set before it was connected, since loading a model can take long. */
  lostAt?: number;
  /** Why it can't start. Without an open call it stays ended until somebody wants it again. */
  cantStart?: string;
}

export class Parts {
  private parts = new Map<PartName, Part>();
  private readonly file: string;
  /** The process of each part, also of those that the hub before this one has started. */
  private old: Partial<Record<PartName, Noted & { folder: string }>> = {};
  private isEnding = false;

  constructor(
    private readonly folder: string,
    private readonly now: () => number,
    private readonly log: Log,
    private readonly changed: () => void,
  ) {
    this.file = join(folder, "run", "parts.json");
    if (!existsSync(this.file)) return;
    try {
      this.old = JSON.parse(readFileSync(this.file, "utf8")) ?? {};
    } catch {
      // Killed while writing. Then the parts are not known, and new ones replace them.
    }
  }

  /** From now on this part is kept running with this command. */
  want(name: PartName, command: string[], connected: boolean): void {
    const known = this.parts.get(name);
    if (known) {
      known.command = command;
      if (known.cantStart === undefined) return;
      // Asking more often doesn't mend a crash. Missing packages may have come in this moment.
      if (known.crashes >= MANY_CRASHES && this.now() < known.startAt) return;
      known.cantStart = undefined;
      known.startAt = this.now();
      return this.tick();
    }
    const waits = this.isRunning(name) ? OLD_PART_MS : 0;
    this.parts.set(name, {
      command,
      connected,
      crashes: 0,
      startedAt: 0,
      startAt: this.now() + waits,
    });
    this.tick();
  }

  connected(name: PartName, connected: boolean): void {
    const part = this.parts.get(name);
    if (!part) return;
    part.connected = connected;
    if (connected) {
      part.killAt = part.lostAt = undefined;
      return;
    }
    // One that this hub has started and that has ended: `onExit` has counted that, before its connection closed.
    if (part.startedAt > 0 && !part.child) return;
    part.lostAt = this.now();
    if (part.child) return;
    // One of an earlier hub: this hub isn't told when it ends, so `tick` looks.
    if (this.isRunning(name)) part.startAt = this.now() + LOST_MS;
    else this.again(name, part);
  }

  isStarting(name: PartName): boolean {
    const part = this.parts.get(name);
    return (
      part !== undefined &&
      !part.connected &&
      part.cantStart === undefined &&
      part.crashes < AGAIN_MS.length
    );
  }

  /** The same as far as it is known now. */
  cantStart(name: PartName): string | undefined {
    return this.parts.get(name)?.cantStart;
  }

  /** Why this part can't start, if it says so soon. Doesn't wait for one that an earlier hub has started. */
  async whyNot(name: PartName): Promise<string | undefined> {
    const part = this.parts.get(name);
    const began = Date.now();
    const isOpen = ({ child, connected, cantStart, crashes }: Part) =>
      !connected &&
      cantStart === undefined &&
      (child !== undefined || crashes > 0) &&
      Date.now() - began < (crashes > 0 ? CRASHING_MS : CANT_START_MS);
    while (part && isOpen(part)) await Bun.sleep(20);
    return part?.cantStart;
  }

  /**
   * Ends a part that hangs. The new one is started like after a crash. Returns false if it is not certain which
   * process it is: that one is left alone, and only its connection can be closed.
   */
  replace(name: PartName): boolean {
    const part = this.parts.get(name);
    if (!part || part.killAt !== undefined) return true;
    this.log.write("part.hung", { part: name });
    if (!this.isRunning(name)) return false;
    part.killAt = this.now() + END_MS;
    this.signal(name, "SIGTERM");
    return true;
  }

  tick(inCall = false): void {
    if (this.isEnding) return;
    for (const [name, part] of this.parts)
      if (part.child && part.lostAt !== undefined && this.now() - part.lostAt >= LOST_MS)
        this.replace(name);
    for (const [name, part] of this.parts)
      if (part.killAt !== undefined && this.now() >= part.killAt) {
        part.killAt = this.now() + END_MS;
        this.signal(name, "SIGKILL");
      }
    for (const [name, part] of this.parts)
      if (!part.connected && !part.child && (part.cantStart === undefined || inCall)) {
        if (this.now() >= part.startAt) this.start(name, part);
        else if (part.lostAt !== undefined && !this.isRunning(name)) this.again(name, part);
      }
  }

  private start(name: PartName, part: Part): void {
    const [program, ...rest] = part.command;
    part.startedAt = this.now();
    part.killAt = part.lostAt = part.cantStart = undefined;
    // One that an earlier hub has started and that did not connect in time. It would keep its memory, and
    // could take the place of the new one when it wakes up.
    if (this.isRunning(name)) {
      this.log.write("part.left", { part: name, pid: this.old[name]?.pid });
      this.signal(name, "SIGKILL");
    }
    let output: number | undefined;
    try {
      output = openSync(join(this.folder, "log", `${name}.out.log`), "w", 0o600);
      const child = Bun.spawn([program as string, ...rest], {
        stdin: "ignore",
        stdout: output,
        stderr: output,
        env: { ...ownEnv(), AGENT_COMMS_DIR: this.folder },
        onExit: (_, code, signal) => {
          this.log.write("part.end", {
            part: name,
            code: code ?? undefined,
            signal: signal ?? undefined,
          });
          part.child = undefined;
          part.killAt = part.lostAt = undefined;
          if (this.isEnding) return;
          if (code !== CANT_START) return this.again(name, part);
          part.crashes = 0;
          part.cantStart = this.lastLine(name);
          part.startAt = this.now() + CANT_START_AGAIN_MS;
          this.changed();
        },
      });
      // It outlives the hub if that crashes, and connects to the next one.
      child.unref();
      part.child = child;
      this.log.write("part.start", { part: name, pid: child.pid });
      this.remember(name, child.pid);
    } catch (error) {
      this.log.write("part.failed", { part: name, code: (error as { code?: string }).code });
      this.again(name, part);
    } finally {
      if (output !== undefined) closeSync(output); // The part has its own by now.
    }
  }

  private lastLine(name: PartName): string {
    try {
      const lines = readFileSync(join(this.folder, "log", `${name}.out.log`), "utf8").trim();
      return lines.slice(lines.lastIndexOf("\n") + 1).slice(0, 1000) || `The ${name} can't start.`;
    } catch {
      return `The ${name} can't start.`;
    }
  }

  private again(name: PartName, part: Part): void {
    if (this.now() - part.startedAt >= STABLE_MS) part.crashes = 0;
    part.startAt = this.now() + (AGAIN_MS[Math.min(part.crashes, AGAIN_MS.length - 1)] as number);
    part.crashes += 1;
    part.lostAt = undefined;
    this.log.write("part.again", { part: name, crashes: part.crashes });
    if (name === "link" && part.crashes >= MANY_CRASHES) {
      const output = join(this.folder, "log", `${name}.out.log`);
      part.cantStart = `The part that connects to the page has crashed ${part.crashes} times in a row, so nobody can join. It is tried again at most once a minute. What it wrote last is in ${output}.`;
      part.startAt = this.now() + CANT_START_AGAIN_MS;
    }
    this.changed();
  }

  private remember(name: PartName, pid: number): void {
    this.old[name] = { pid, started: startOf(pid), folder: this.folder };
    writeFileSync(`${this.file}.new`, JSON.stringify(this.old), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }

  /** A part that this hub has started, or one that an earlier hub for this folder has left. */
  private isRunning(name: PartName): boolean {
    const child = this.parts.get(name)?.child;
    if (child) return child.exitCode === null && child.signalCode === null;
    const old = this.old[name];
    if (!old) return false;
    const found = old.folder === this.folder ? look(old) : "unknown";
    // Rather leave a part running than end something that is not ours.
    if (found === "unknown") this.log.write("part.unknown", { part: name, pid: old.pid });
    if (found !== "same") delete this.old[name];
    return found === "same";
  }

  /** Ends both, also those that an earlier hub has started, and one that hangs too. */
  async end(): Promise<void> {
    this.isEnding = true;
    const names = ["link", "speech"] as const;
    const areGone = async (ms: number) => {
      const last = Date.now() + ms;
      while (names.some((name) => this.isRunning(name))) {
        if (Date.now() >= last) return false;
        await Bun.sleep(50);
      }
      return true;
    };
    for (const name of names) this.signal(name, "SIGTERM");
    if (await areGone(LAST_MS)) return;
    for (const name of names) this.signal(name, "SIGKILL");
    // Until the system has really ended them, which takes a moment.
    await areGone(KILLED_MS);
  }

  private signal(name: PartName, signal: NodeJS.Signals): void {
    if (!this.isRunning(name)) return;
    const child = this.parts.get(name)?.child;
    if (child) return child.kill(signal);
    try {
      process.kill((this.old[name] as Noted).pid, signal);
    } catch {
      // It has ended in this moment.
    }
  }
}
