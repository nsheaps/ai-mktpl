// The page from the user's own computer: a program beside the hub (page/own.ts). It has nothing to do with the
// call: if it fails, only its address is missing. The hub never waits for it, neither at the start nor at the end.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ownEnv } from "../session/env";
import type { Log } from "./log";

/** `taken`: the port it should have had, but somebody else has it. */
export type PageAt = { address: string; taken?: number } | { text: string };

/** Waiting times before each new start after a crash; the last one repeats. */
const AGAIN_MS = [1000, 5000, 30_000, 300_000];
/** After so long without a crash the waiting times begin at the first again. */
const STABLE_MS = 60_000;
/** It ends with this number if starting it again changes nothing. It is tried again when somebody asks. */
const CANT_START = 78;
/** And with this one if all its ports are taken: it says so, too, but one of them may be free later. */
const PORTS_TAKEN = 75;
const WHY = new Map([
  [CANT_START, "cant-start"],
  [PORTS_TAKEN, "ports-taken"],
]);
/** Whoever asks waits so long at most. Building takes a second, and a port that is taken 5 more. */
const ASK_MS = 10_000;
const NOT_THERE = "The page on this computer can't be opened at the moment.";

/** On by default, whatever the hub's folder is. `port`: AGENT_COMMS_PAGE; without one `own.ts` takes 28417. */
export function pageCommand(plugin: string, data: string, port?: string): string[] | undefined {
  const server = join(plugin, "page", "own.ts");
  if (port === "none" || !existsSync(server)) return;
  return [process.execPath, "--no-install", server, data, ...(port ? [port] : [])];
}

export class OwnPage {
  private child?: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private at?: PageAt;
  private waiting: ((at: PageAt) => void)[] = [];
  private crashes = 0;
  private startedAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private isEnding = false;

  constructor(
    private readonly command: string[],
    private readonly log: Log,
    /** Whether an open call has this code. It is never logged. */
    private readonly knows: (code: string) => boolean,
  ) {}

  start(): void {
    if (this.child || this.isEnding) return;
    clearTimeout(this.timer);
    this.at = undefined;
    this.startedAt = Date.now();
    try {
      const [program, ...rest] = this.command;
      const child = Bun.spawn([program as string, ...rest], {
        // It ends when this pipe closes, so also if the hub is killed.
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: ownEnv(),
      });
      this.child = child;
      child.unref();
      this.log.write("page.start", { pid: child.pid });
      void this.follow(child);
    } catch (error) {
      this.log.write("page.failed", { code: (error as { code?: string }).code });
      this.again();
    }
  }

  private async follow(child: Bun.Subprocess<"pipe", "pipe", "pipe">): Promise<void> {
    const faults = new Response(child.stderr).text().catch(() => "");
    let rest = "";
    const decoder = new TextDecoder();
    try {
      for await (const part of child.stdout) {
        const lines = (rest + decoder.decode(part, { stream: true })).split("\n");
        rest = lines.pop() as string;
        for (const line of lines) void this.heard(child, line);
      }
    } catch {
      child.kill("SIGKILL"); // It can't be heard any more. Its end is dealt with below.
    }
    const code = await child.exited;
    this.child = undefined;
    if (this.isEnding) return;
    const why = WHY.get(code);
    this.log.write("page.end", { code, ...(why ? { why } : {}) });
    const text = (await faults).trim().split("\n").at(-1)?.slice(0, 1000);
    // Without a place to be opened at: whoever asks now hears why.
    this.tell({ text: (why && text) || NOT_THERE });
    if (code !== CANT_START) this.again();
  }

  /** Never fails: a fault here must not reach the hub, which would end with the call. */
  private async heard(child: Bun.Subprocess<"pipe", "pipe", "pipe">, line: string): Promise<void> {
    try {
      const { port, taken, ask, code } = JSON.parse(line);
      if (Number.isInteger(ask)) {
        await child.stdin.write(`${JSON.stringify({ re: ask, own: this.knows(String(code)) })}\n`);
        await child.stdin.flush();
        return;
      }
      if (this.at || !Number.isInteger(port)) return;
      const other = Number.isInteger(taken) ? { taken: Number(taken) } : {};
      this.log.write("page.at", { port, ...other });
      this.tell({ address: `http://localhost:${port}/`, ...other });
    } catch {
      // Not one of its two sentences, or it has just ended.
    }
  }

  private tell(at: PageAt): void {
    this.at = at;
    for (const tell of this.waiting.splice(0)) tell(at);
  }

  private again(): void {
    if (Date.now() - this.startedAt >= STABLE_MS) this.crashes = 0;
    const wait = AGAIN_MS[Math.min(this.crashes++, AGAIN_MS.length - 1)] as number;
    this.timer = setTimeout(() => this.start(), wait);
  }

  /** Where it is. If it isn't running, it is started, since what was missing may be there now. */
  where(ms = ASK_MS): Promise<PageAt> {
    if (this.at && "address" in this.at && this.child) return Promise.resolve(this.at);
    this.start();
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        this.waiting = this.waiting.filter((one) => one !== tell);
        resolve({ text: NOT_THERE });
      }, ms);
      const tell = (at: PageAt) => {
        clearTimeout(late);
        resolve(at);
      };
      this.waiting.push(tell);
    });
  }

  end(): void {
    this.isEnding = true;
    clearTimeout(this.timer);
    this.tell({ text: NOT_THERE });
    this.child?.kill("SIGTERM");
  }
}
