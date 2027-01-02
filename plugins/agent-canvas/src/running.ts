// How `stop` finds the canvas that is running: its port and a key, in a file only this user can read.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** `session`: the Claude Code session that started it, if one did. */
type Running = { port: number; key: string; session?: string };

/** What `tell` takes to ask which number is open. */
export const OPEN_NOW = "open now";

export class RunningFile {
  constructor(
    private readonly folder = join(
      process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
      "agent-canvas",
    ),
  ) {}

  private get file(): string {
    return join(this.folder, "running.json");
  }

  /** Fails if another canvas is there already. One is left over if that program was killed. */
  async set(running: Running): Promise<void> {
    if (await this.answers()) throw new Error('A canvas is running already. "stop" ends it.');
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await rm(this.file, { force: true });
    await writeFile(this.file, JSON.stringify(running), { mode: 0o600, flag: "wx" });
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true });
  }

  /** What the canvas says once all has ended; undefined if none is running. */
  stop(how = ""): Promise<string | undefined> {
    return this.ask("stop", how);
  }

  /** What the canvas answers; undefined if none is running, or if it can't be told anything. */
  tell(text: string, mostMs?: number): Promise<string | undefined> {
    return this.ask("tell", text, mostMs);
  }

  async session(): Promise<string | undefined> {
    return (await this.get())?.session;
  }

  private async ask(
    what: "stop" | "tell",
    body?: string,
    mostMs = 90_000,
  ): Promise<string | undefined> {
    const running = await this.get();
    // One limit for both questions.
    const signal = AbortSignal.timeout(mostMs);
    if (!running || !(await this.answers(signal))) return undefined;
    const answer = await fetch(`http://127.0.0.1:${running.port}/${what}`, {
      method: "POST",
      ...(body !== undefined && { body }),
      headers: { "x-agent-canvas": running.key },
      signal,
    });
    return answer.ok ? answer.text() : undefined;
  }

  private async get(): Promise<Running | undefined> {
    try {
      return await Bun.file(this.file).json();
    } catch {
      return undefined;
    }
  }

  /** Whether the program is there now. */
  async answers(most?: AbortSignal): Promise<boolean> {
    const running = await this.get();
    if (!running) return false;
    try {
      const answer = await fetch(`http://127.0.0.1:${running.port}/there`, {
        method: "POST",
        headers: { "x-agent-canvas": running.key },
        signal: AbortSignal.any([AbortSignal.timeout(2000), ...(most ? [most] : [])]),
      });
      return answer.status === 204;
    } catch {
      return false;
    }
  }
}
