import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownEnv } from "../session/env.ts";
import { privateFolder, remove } from "./child.ts";
import { Unusable, type Voice } from "./engine.ts";
import { readWav } from "./wav.ts";

const LIMIT_MS = 120_000;

/** The Mac's own voices. The program writes to a file only and plays nothing. */
export class MacVoice implements Voice {
  private names?: Promise<Set<string>>;

  async speak(text: string, voice: string, signal: AbortSignal): Promise<Int16Array> {
    this.names ??= installed();
    if (!(await this.names).has(voice)) {
      this.names = undefined; // it may be installed by the next time
      throw new Unusable(`The voice "${voice}" is not installed.`);
    }
    const folder = privateFolder();
    try {
      const file = join(folder, "v.wav");
      const child = Bun.spawn(
        [
          "/usr/bin/say",
          "-v",
          voice,
          "-o",
          file,
          "--file-format=WAVE",
          "--data-format=LEI16@16000",
          "-f",
          "-",
        ],
        {
          // Through the pipe: arguments can be seen by every program on the Mac.
          // `[[` starts a command to the voice, and the text may come from anywhere.
          stdin: new Blob([text.replaceAll("[[", "[ [")]),
          stdout: "ignore",
          stderr: "ignore",
          env: ownEnv(),
          signal: AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]),
        },
      );
      const code = await child.exited;
      signal.throwIfAborted();
      if (code !== 0) throw new Error("The voice could not make the sound.");
      return readWav(readFileSync(file));
    } finally {
      remove(folder);
    }
  }

  async close() {}
}

/** In their place when they are turned off. */
export const noMacVoice: Voice = {
  speak: () => Promise.reject(new Unusable("The Mac's own voices are turned off.")),
  close: async () => {},
};

export async function installed(): Promise<Set<string>> {
  const child = Bun.spawn(["/usr/bin/say", "-v", "?"], { env: ownEnv() });
  const list = await new Response(child.stdout).text();
  const names = new Set<string>();
  for (const line of list.split("\n")) {
    const name = /^(.+?)\s+[a-z]{2,3}_[A-Z0-9]{2,3}\s+#/.exec(line)?.[1];
    if (name) names.add(name);
  }
  return names;
}
