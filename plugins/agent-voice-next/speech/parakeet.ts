import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { TranscribeModel } from "transcribe-cpp";
import { words } from "./echo.ts";
import { type Heard, Missing, type Recogniser, SETUP, Unusable } from "./engine.ts";
import { find, noteDamaged } from "./packages.ts";
import { folder } from "./settings.ts";

/** Generous: a busy Mac is slow and not broken. */
export const LIMIT_MS = 60_000;
const SILENCE = 4800; // 0.3 seconds

/** Sounds that aren't words. Alone they never count as something said. */
const FILLER = new Set(["uh", "um", "mm", "mhm", "hm", "hmm", "huh", "ah", "oh", "er"]);
/**
 * What it writes over noise, too. Over 50 made noises its certainty of the first
 * piece was at most 0.94 then, and mostly 0.97 or more for the same words really spoken.
 */
const INVENTED = new Set(["yeah", "okay", "you"]);

/** `certain`: how certain the engine is of the first piece of a word, from 0 to 1. */
export function judge(raw: string, certain: number): Heard {
  const text = raw.replace(/\s+/g, " ").trim();
  const said = words(text).filter((word) => !FILLER.has(word));
  if (words(text).length === 0) return { text: "" };
  if (said.length === 0) return { text: "", doubt: text };
  return { text, certain, ...(said.every((word) => INVENTED.has(word)) ? { invented: true } : {}) };
}

/** Parakeet in the library transcribe.cpp (MIT), inside this process. */
export class Parakeet implements Recogniser {
  readonly sure = 1; // what it invents is known, see `judge`
  private model?: Promise<TranscribeModel>;

  constructor(private readonly file: string) {}

  async recognise(pcm: Int16Array): Promise<Heard> {
    const model = await (this.model ??= load(this.file, "Parakeet").catch((error) => {
      this.model = undefined; // the file may be there at the next try
      throw error;
    }));
    const first = await this.once(model, pcm, 0);
    if (first.text !== "" && !first.invented) return first;
    // At some lengths it returns nothing although there is a word. The same sound with silence
    // around it then gives the word. A second look costs about 20 ms.
    const second = await this.once(model, pcm, SILENCE);
    if (second.text === "") return first;
    if (first.text === "" || !second.invented) return second;
    return (second.certain ?? 0) > (first.certain ?? 0) ? second : first;
  }

  private async once(model: TranscribeModel, pcm: Int16Array, around: number): Promise<Heard> {
    const { text, tokens } = await model.transcribe(floats(pcm, around), {
      signal: AbortSignal.timeout(LIMIT_MS),
      timestamps: "token", // only then it tells how certain it is
    });
    return judge(text, tokens[0]?.p ?? 0);
  }

  async close() {
    const model = this.model;
    this.model = undefined;
    (await model?.catch(() => undefined))?.dispose();
  }
}

/** From -1 to 1, with silence `around` it. */
export function floats(pcm: Int16Array, around = 0): Float32Array {
  const sound = new Float32Array(pcm.length + 2 * around);
  for (let i = 0; i < pcm.length; i++) sound[i + around] = pcm[i]! / 32768;
  return sound;
}

export async function load(
  file: string,
  name: string,
  packages = () => find("transcribe-cpp"),
): Promise<TranscribeModel> {
  if (!existsSync(file)) {
    // The setup brings only this one, and only to its usual place.
    const usual = name === "Parakeet" && dirname(file) === join(folder(), "models");
    const help = usual ? SETUP : "Look at its place in speech.json.";
    throw new Missing(`The speech model is missing: ${basename(file)}. ${help}`);
  }
  const path = await packages().catch((error) => {
    if (error instanceof Missing) throw error;
    throw new Unusable(`${name}'s packages can't be used.`);
  });
  const library: typeof import("transcribe-cpp") = await import(path).catch(() => {
    noteDamaged(path); // `main.ts` ends this process once there are new ones
    throw new Unusable(`Speech's packages are damaged. ${SETUP}`);
  });
  try {
    return await library.TranscribeModel.load(file);
  } catch {
    throw new Unusable(`${name} can't be started on this Mac.`);
  }
}
