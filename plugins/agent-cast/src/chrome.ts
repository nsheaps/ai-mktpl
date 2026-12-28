// Google Chrome, always with an empty profile of its own, so nobody is signed in anywhere.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { Plain } from "./plain.ts";

export function findChrome(): string {
  const places = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...["google-chrome", "chromium"].map((name) => Bun.which(name)),
  ];
  const found = places.find((place) => place && Bun.file(place).size > 0);
  if (!found) throw new Plain("A page needs Google Chrome on this Mac. A picture file doesn't.");
  return found;
}

const PROFILE_OPTIONS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-sync",
  "--use-mock-keychain",
];

type Reply = {
  id?: number;
  sessionId?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
};

/** One Chrome, led over a pipe that no other program can reach. */
export class Chrome {
  /** Ends when Chrome does, for example because the user closes it. */
  readonly ended: Promise<void>;
  onEvent: (method: string, params: Record<string, unknown>) => void = () => {};
  private gone = false;
  private last = 0;
  private readonly waits = new Map<number, (reply: Reply) => void>();

  private constructor(
    private readonly child: ChildProcess,
    private readonly folder: string,
    private readonly ms: number,
  ) {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.ended = promise;
    const over = () => {
      this.gone = true;
      for (const done of this.waits.values()) done({ error: { message: "Chrome has ended" } });
      resolve();
    };
    child.once("exit", over);
    child.once("error", over);
    let rest = "";
    const output = child.stdio[4] as Readable;
    output.setEncoding("utf8");
    output.on("data", (piece: string) => {
      const texts = (rest + piece).split("\0");
      rest = texts.pop() ?? "";
      for (const text of texts) this.arrived(JSON.parse(text));
    });
    child.stdio[3]?.on("error", () => {});
  }

  static async start(program: string, options: string[], ms: number): Promise<Chrome> {
    const folder = await mkdtemp(join(tmpdir(), "agent-cast-"));
    const own = ["--remote-debugging-pipe", `--user-data-dir=${folder}`, ...PROFILE_OPTIONS];
    try {
      const child = spawn(program, [...own, ...options], {
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      });
      return new Chrome(child, folder, ms);
    } catch (error) {
      await rm(folder, { recursive: true, force: true }); // It didn't even start.
      throw error;
    }
  }

  async ask(method: string, params = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.gone) throw new Error("Chrome has ended");
    const id = ++this.last;
    const { promise, resolve } = Promise.withResolvers<Reply>();
    const timer = setTimeout(() => resolve({ error: { message: "No answer" } }), this.ms);
    this.waits.set(id, resolve);
    (this.child.stdio[3] as Writable).write(
      `${JSON.stringify({ id, method, params, sessionId })}\0`,
    );
    const { result, error } = await promise;
    clearTimeout(timer);
    this.waits.delete(id);
    if (error) throw new Error(error.message);
    return result ?? {};
  }

  async close(): Promise<void> {
    await this.ask("Browser.close").catch(() => {});
    await Promise.race([this.ended, Bun.sleep(3000)]);
    this.child.kill("SIGKILL");
    await rm(this.folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  private arrived(reply: Reply): void {
    if (reply.id !== undefined) this.waits.get(reply.id)?.(reply);
    else if (reply.method) this.onEvent(reply.method, reply.params ?? {});
  }
}
