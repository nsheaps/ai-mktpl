import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { answers, askHere, privateFolder, remove, serve } from "./child.ts";
import { Missing, SETUP, Unusable, type Voice } from "./engine.ts";
import { samples } from "./frames.ts";
import { endInWords } from "./numbers.ts";
import { to16k } from "./resample.ts";

const START_MS = 30_000;
/** Longer than this for a sentence, and another voice speaks. It normally takes under a second. */
const PATIENCE_MS = 5_000;
/** Loading the model can take long on a busy Mac. `cli.ts` waits this long, because no other voice steps in. */
export const LIMIT_MS = 120_000;

/**
 * Speech models in Ollama (MIT), https://docs.ollama.com/capabilities/speech. It runs a server of
 * its own, because the one of another program ends with that program. The models are shared and
 * only read: NOPRUNE stops a starting server from tidying them up.
 */
export class Phonon implements Voice {
  private server?: { url: string; stop: () => Promise<void> };
  private starting?: Promise<string>;
  private slow = false;
  private answered = false; // the server has started

  constructor(
    private readonly model = "phonon",
    private readonly program = "ollama",
    private readonly patience = PATIENCE_MS,
  ) {}

  async speak(text: string, voice: string, signal: AbortSignal): Promise<Int16Array> {
    signal.throwIfAborted();
    // One sentence has waited already. The others don't have to.
    if (this.slow) throw new Error("Ollama takes too long.");
    // Not stopped when nobody waits any more: Ollama would begin to load the model anew.
    const work = this.make(text, voice);
    const sound = await inTime(work, this.patience, signal);
    signal.throwIfAborted();
    if (sound) return sound;
    this.slow = true;
    void work
      .catch(() => {})
      .finally(() => {
        this.slow = false;
      });
    void this.endIfFrozen();
    throw new Error("Ollama takes too long.");
  }

  private async make(text: string, voice: string): Promise<Int16Array> {
    const url = await this.start();
    let response: Response;
    let sound: ArrayBuffer;
    try {
      response = await askHere(`${url}/v1/audio/speech`, {
        method: "POST",
        body: JSON.stringify({
          model: this.model,
          input: endInWords(text),
          voice,
          response_format: "pcm",
        }),
        signal: AbortSignal.timeout(LIMIT_MS),
      });
      sound = await response.arrayBuffer();
    } catch {
      if (this.server?.url === url) void this.close(); // the next try starts a new one
      throw new Error("Ollama does not answer.");
    }
    if (response.status === 404) {
      if (this.server?.url === url) void this.close(); // what has changed since counts for the next try
      // It says in JSON that a model is missing. An address that it doesn't know gets plain text.
      // Not `Missing`: only a reply may start it again for this, not a look every few seconds.
      if (Buffer.from(sound).toString().startsWith("{")) throw new Unusable(this.noModel);
      throw new Unusable("Ollama is too old for the voice. It can speak from 0.40.9 on.");
    }
    if (response.status === 400) throw new Unusable(`Ollama has no voice "${voice}".`);
    if (!response.ok) throw new Error("Ollama could not make the sound.");
    return to16k(samples(Buffer.from(sound)));
  }

  /** One that is only slow or still loading answers a simple question. */
  private async endIfFrozen() {
    const server = this.server;
    if (!server || !this.answered) return;
    try {
      await askHere(server.url, { signal: AbortSignal.timeout(this.patience) });
    } catch {
      if (this.server === server) await this.close();
    }
  }

  async close() {
    const server = this.server;
    this.server = this.starting = undefined;
    this.answered = false;
    await server?.stop();
  }

  private start(): Promise<string> {
    this.starting ??= this.launch().catch(async (error) => {
      await this.close();
      throw error;
    });
    return this.starting;
  }

  /**
   * A folder with this one model, whose large files are links. Every account on this Mac can reach
   * the port, and Ollama lets anybody delete models: then only the links are gone.
   */
  private view(to: string): string {
    const from = process.env.OLLAMA_MODELS || join(homedir(), ".ollama", "models");
    const manifest = join("manifests", "registry.ollama.ai", "library", this.model, "latest");
    let text: string;
    try {
      text = readFileSync(join(from, manifest), "utf8");
    } catch {
      throw new Missing(this.noModel);
    }
    const files = [...text.matchAll(/"digest"\s*:\s*"sha256:([0-9a-f]{64})"/g)].map(
      ([, digest]) => `sha256-${digest}`,
    );
    // Without one of them Ollama would be started for nothing.
    if (!files.every((file) => existsSync(join(from, "blobs", file))))
      throw new Missing(this.noModel);
    mkdirSync(dirname(join(to, manifest)), { recursive: true });
    writeFileSync(join(to, manifest), text);
    mkdirSync(join(to, "blobs"));
    for (const file of new Set(files))
      symlinkSync(join(from, "blobs", file), join(to, "blobs", file));
    return to;
  }

  private get noModel() {
    return `Ollama has no model "${this.model}". ${SETUP}`;
  }

  private async launch(): Promise<string> {
    const program = Bun.which(this.program);
    if (!program) throw new Missing(`Ollama is not installed. ${SETUP}`);
    const host = `127.0.0.1:${freePort()}`;
    const url = `http://${host}`;
    const folder = privateFolder();
    let models: string;
    try {
      models = this.view(join(folder, "models"));
    } catch (error) {
      remove(folder); // without the model this comes with every reply
      throw error;
    }
    const end = serve([program, "serve"], folder, {
      OLLAMA_HOST: host,
      OLLAMA_NOPRUNE: "1",
      // Without this it asks ollama.com for lists of models at its start and again every 4 hours,
      // signed with the key of this account in ~/.ollama.
      OLLAMA_NO_CLOUD: "1",
      OLLAMA_MODELS: models,
    });
    this.server = {
      url,
      stop: async () => {
        await end();
        remove(folder);
      },
    };
    if (await answers(START_MS, () => askHere(url))) {
      this.answered = true;
      return url;
    }
    throw new Error("Ollama did not start.");
  }
}

/** Nothing if it takes too long or isn't wanted any more. */
async function inTime<T>(work: Promise<T>, ms: number, signal: AbortSignal) {
  let stop = () => {};
  const over = new Promise<undefined>((resolve) => {
    const timer = setTimeout(() => stop(), ms);
    stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(undefined);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work, over]);
  } finally {
    stop();
  }
}

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = server;
  void server.stop(true);
  return port!;
}
