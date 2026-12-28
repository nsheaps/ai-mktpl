// For setup.sh and the check at a session's start: where each part belongs, and whether it is there.
// The parts themselves say where they look. Reads only.
//
//   facts.ts                          all of it, one line each, with tabs between
//   facts.ts --check <part> <folder>  ends with 0 if the packages in that folder are complete
//   facts.ts --ready                  "no" if something is missing that nobody has declined
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { NEEDED, packagesFolder as speechFolder } from "../../speech/packages.ts";
import { folder, readSettings, standard } from "../../speech/settings.ts";

const plugin = join(import.meta.dir, "../..");
const speech = join(plugin, "speech");

/** agent-comms: the one whose background program the sessions start, else the one beside this plugin. */
function agentComms(): string | undefined {
  const places: string[] = [];
  try {
    const { command } = JSON.parse(readFileSync(join(folder(), "start.json"), "utf8"));
    places.push(dirname(dirname(command.at(-1))));
  } catch {
    // Not there before the first session.
  }
  places.push(join(plugin, "../agent-comms"));
  // In the marketplace's cache each version has a folder of its own.
  const versions = join(plugin, "../../agent-comms");
  if (existsSync(versions))
    places.push(
      ...readdirSync(versions)
        .filter((name) => /^\d+\.\d+\.\d+/.test(name))
        .sort((a, b) => Bun.semver.order(b, a))
        .map((name) => join(versions, name)),
    );
  return places.find((place) => existsSync(join(place, "link/mac/packages.ts")));
}

const comms = agentComms();
const link: typeof import("../../../agent-comms/link/mac/packages.ts") | undefined =
  comms && (await import(join(comms, "link/mac/packages.ts")));

const isComplete = {
  link: (place: string) => !!link && link.missing(link.LINK, place).length === 0,
  speech: (place: string) =>
    ["transcribe-cpp/package.json", ...NEEDED].every((file) =>
      existsSync(join(place, "node_modules", file)),
    ),
};

/** The voice belongs to Ollama and stays in its folder. Another version of it counts too. */
const voices = process.env.OLLAMA_MODELS || join(homedir(), ".ollama/models");
const listed = join(voices, "manifests/registry.ollama.ai/library/phonon/latest");
const parts = (file: string): { digest: string; size: number }[] => {
  const { config, layers } = JSON.parse(readFileSync(file, "utf8"));
  return [config, ...layers];
};
function isVoiceThere(): boolean {
  try {
    return parts(listed).every(
      ({ digest, size }) => statSync(join(voices, "blobs", digest.replace(":", "-"))).size === size,
    );
  } catch {
    return false; // No list, half a list or a file too few: the setup makes it anew.
  }
}

let settings = standard();
try {
  settings = readSettings();
} catch {
  // A broken speech.json: speech itself says so.
}
const SIZES = { parakeet: 731_357_568, whisper: 487_614_201 };
/** A path of the user's own in speech.json is the only one that speech looks at. */
function isModelThere(kind: keyof typeof SIZES): boolean {
  const file = settings.models[kind];
  return existsSync(file) && statSync(file).size === SIZES[kind];
}

function isReady(): boolean {
  let declined: string[] = [];
  try {
    declined = readFileSync(join(folder(), "setup-without"), "utf8").split(/\s+/);
  } catch {
    // Nobody has declined anything.
  }
  const hears = () =>
    isModelThere(settings.engine) &&
    (settings.engine === "whisper" || [speech, speechFolder()].some(isComplete.speech));
  return (
    !!link &&
    [link.LINK, link.packagesFolder()].some(isComplete.link) &&
    (declined.includes("model") || hears()) &&
    (declined.includes("voice") || isVoiceThere())
  );
}

const line = (...all: string[]) => console.log(all.join("\t"));
const [mode, name, place] = process.argv.slice(2);
if (mode === "--check") {
  process.exit(isComplete[name as "link" | "speech"](place!) ? 0 : 1);
} else if (mode === "--ready") {
  // Without agent-comms the setup is not what helps.
  if (comms && !isReady()) console.log("no");
} else {
  const yes = (isThere: boolean) => (isThere ? "yes" : "no");
  if (link && comms) {
    const isThere = [link.LINK, link.packagesFolder()].some(isComplete.link);
    line("comms", "yes", comms);
    line("link", yes(isThere), link.packagesFolder(), link.LINK);
  }
  const isThere = [speech, speechFolder()].some(isComplete.speech);
  line("speech", yes(isThere), speechFolder(), speech);
  line("model", yes(isModelThere("parakeet")), settings.models.parakeet);
  line("whisper", yes(isModelThere("whisper")), settings.models.whisper);
  line("voice", yes(isVoiceThere()), voices, listed);
  const list = parts(join(import.meta.dir, "phonon.json"));
  for (const one of new Set(list.map(({ digest }) => digest.slice(7)))) line("part", one);
}
