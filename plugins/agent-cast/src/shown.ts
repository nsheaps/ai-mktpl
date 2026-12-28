// Remembers what this command has started, per device, so that `stop` ends nothing else.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** `url`: of a picture in Google's receiver. `appId`: a receiver of our own instead. */
export type Shown = {
  sessionId: string;
  url?: string;
  appId?: string;
  /** The number that the receiver has given to our picture, for when it doesn't name the address. */
  mediaSessionId?: number;
};

export const isSame = (one: Shown | undefined, two: Shown): boolean =>
  one?.sessionId === two.sessionId && one.url === two.url;

export class Memory {
  constructor(
    private readonly folder = join(
      process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
      "agent-cast",
    ),
  ) {}

  private get file(): string {
    return join(this.folder, "shown.json");
  }

  async get(device: string): Promise<Shown | undefined> {
    return (await this.all())[device];
  }

  async set(device: string, shown: Shown | undefined): Promise<void> {
    const all = { ...(await this.all()), [device]: shown };
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const next = `${this.file}.${crypto.randomUUID()}`;
    await writeFile(next, JSON.stringify(all), { mode: 0o600 });
    await rename(next, this.file);
  }

  /** Only if it is still this one: another `show` may have written its own since. */
  async forget(device: string, shown: Shown): Promise<void> {
    if (isSame(await this.get(device), shown)) await this.set(device, undefined);
  }

  /** A file that can't be read counts as empty: then nothing is ended. */
  private async all(): Promise<Record<string, Shown | undefined>> {
    try {
      return await Bun.file(this.file).json();
    } catch {
      return {};
    }
  }
}
