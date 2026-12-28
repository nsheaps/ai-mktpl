import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type Settings = {
  engine: "parakeet" | "whisper";
  /** Whether Whisper steps in if Parakeet can't be used. Only if somebody has chosen that. */
  fallback: "none" | "whisper";
  /** File of the model for each engine. */
  models: { parakeet: string; whisper: string; nemotron: string };
  /** `auto`: a second language is understood as well as English, so far Vietnamese. Only with Parakeet. */
  language: "en" | "auto";
  /** Names used in the call, and the voice for each: `phonon:Imogen`, `mac:Daniel`. */
  voices: Record<string, string>;
  /** Speaks if the voice that was asked for can't. */
  spare: string;
  /**
   * Off: `say` is never started, whoever asks for one of its voices. Their licence covers only
   * personal use, so somebody has to choose them.
   */
  macVoices: boolean;
  /** Loudness from 0 to 1 below which everything is silence. */
  least: number;
};

export const folder = () => process.env.AGENT_COMMS_DIR ?? join(homedir(), ".agent-comms");

export const IMOGEN = "phonon:Imogen";

export const standard = (): Settings => ({
  engine: "parakeet",
  fallback: "none",
  models: {
    parakeet: join(folder(), "models", "parakeet-unified-en-0.6b-Q8_0.gguf"),
    whisper: join(folder(), "models", "ggml-small.en.bin"),
    nemotron: join(folder(), "models", "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf"),
  },
  language: "en",
  voices: { default: IMOGEN, second: IMOGEN },
  spare: IMOGEN,
  macVoices: false,
  least: 0.003,
});

/** `speech.json` in the folder of agent-comms; every field may be left out. */
export function readSettings(file = join(folder(), "speech.json")): Settings {
  const settings = standard();
  const name = basename(file); // the page shows it, and the folder has the name of the user
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    // A link that leads nowhere isn't "no file": what it should name may turn the Mac's voices off.
    const none = !lstatSync(file, { throwIfNoEntry: false });
    if (none && (error as NodeJS.ErrnoException).code === "ENOENT") return settings;
    throw new Error(`${name} can't be read.`);
  }
  let given: Partial<Record<keyof Settings, unknown>>;
  try {
    given = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not JSON.`);
  }
  const wrong = (field: string) => new Error(`${name}: "${field}" has a wrong value.`);
  if (typeof given !== "object" || given === null) throw new Error(`${name} is no JSON object.`);
  if (given.engine !== undefined) {
    if (given.engine !== "parakeet" && given.engine !== "whisper") throw wrong("engine");
    settings.engine = given.engine;
  }
  if (given.fallback !== undefined) {
    if (given.fallback !== "none" && given.fallback !== "whisper") throw wrong("fallback");
    settings.fallback = given.fallback;
  }
  if (given.language !== undefined) {
    if (given.language !== "en" && given.language !== "auto") throw wrong("language");
    settings.language = given.language;
  }
  if (given.macVoices !== undefined) {
    if (typeof given.macVoices !== "boolean") throw wrong("macVoices");
    settings.macVoices = given.macVoices;
  }
  if (given.spare !== undefined) {
    if (typeof given.spare !== "string") throw wrong("spare");
    settings.spare = given.spare;
  }
  for (const field of ["models", "voices"] as const) {
    const value = given[field];
    if (value === undefined) continue;
    if (typeof value !== "object" || value === null) throw wrong(field);
    for (const [key, one] of Object.entries(value)) {
      if (typeof one !== "string" || one === "") throw wrong(`${field}.${key}`);
      Object.assign(settings[field], { [key]: one.replace(/^~(?=\/)/, homedir()) });
    }
  }
  if (given.least !== undefined) {
    if (typeof given.least !== "number" || !(given.least >= 0 && given.least < 1))
      throw wrong("least");
    settings.least = given.least;
  }
  return settings;
}

/**
 * With a wrong file the standard counts, and `fault` says what is wrong. So Whisper and the Mac's own
 * voices, which somebody has to choose, are off then.
 */
export function startSettings(file?: string): { settings: Settings; fault?: string } {
  try {
    return { settings: readSettings(file) };
  } catch (error) {
    return { settings: standard(), fault: (error as Error).message };
  }
}
