import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { answers, askHere, privateFolder, remove, serve } from "./child.ts";
import { type Heard, Missing, type Recogniser, Unusable } from "./engine.ts";
import { writeWav } from "./wav.ts";

/**
 * Generous, because a busy Mac is slow and not broken. A limit is needed all the same: a program
 * that hangs would hold back every word.
 */
const LIMIT_MS = 60_000;
const START_MS = 60_000;

type Segment = { text: string; no_speech_prob?: number; avg_logprob?: number };

/** whisper.cpp's server (MIT), installed on its own, for example with Homebrew. */
export class Whisper implements Recogniser {
  readonly sure = 2; // it invents words where there are none
  private server?: { stop: () => Promise<void> };
  private starting?: Promise<string>;

  constructor(
    private readonly model: string,
    private readonly program = "whisper-server",
  ) {}

  async recognise(pcm: Int16Array): Promise<Heard> {
    const socket = await this.start();
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(writeWav(pcm))]), "sound.wav");
    form.set("response_format", "verbose_json");
    form.set("temperature", "0");
    form.set("temperature_inc", "0");
    let answer: { segments?: Segment[]; error?: unknown };
    try {
      const response = await askHere("http://whisper/inference", {
        method: "POST",
        body: form,
        unix: socket,
        signal: AbortSignal.timeout(LIMIT_MS),
      });
      answer = (await response.json()) as typeof answer;
    } catch {
      await this.close(); // the next try starts a new one
      throw new Error("The speech recogniser stopped or did not answer.");
    }
    if (!Array.isArray(answer.segments)) throw new Error("The speech recogniser gave no result.");
    return judge(answer.segments);
  }

  async close() {
    const server = this.server;
    this.server = this.starting = undefined;
    await server?.stop();
  }

  private start(): Promise<string> {
    this.starting ??= this.launch().catch(async (error) => {
      await this.close();
      throw error;
    });
    return this.starting;
  }

  private async launch(): Promise<string> {
    if (!existsSync(this.model))
      throw new Missing(`The speech model is missing: ${basename(this.model)}.`);
    const program = Bun.which(this.program);
    if (!program) throw new Unusable(`${this.program} is not installed.`);
    const folder = privateFolder();
    const socket = join(folder, "w.sock"); // not a port: other accounts can't reach it
    const args = ["-m", this.model, "--host", socket, "-l", "en", "-sns", "-nlp"];
    const end = serve([program, ...args], folder);
    this.server = {
      stop: async () => {
        await end();
        remove(folder);
      },
    };
    if (await answers(START_MS, () => askHere("http://whisper/", { unix: socket }))) return socket;
    throw new Error("The speech recogniser did not start.");
  }
}

/** Phrases from its training films that it writes over silence and noise. */
const INVENTED =
  /^(thank you( (so|very) much)?|thanks( (so much )?for watching)?|you|bye( bye)?|please subscribe|subscribe|the end|so|okay|oh|hmm*|uh|ah|mm+)$/;

export function judge(segments: Segment[]): Heard {
  const sure: string[] = [];
  const doubt: string[] = [];
  for (const segment of segments) {
    const text = segment.text
      .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const plain = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim();
    if (plain === "") continue;
    const silent = segment.no_speech_prob ?? 0;
    const likely = segment.avg_logprob ?? 0;
    const good =
      silent < 0.6 &&
      likely > -1 &&
      !(silent > 0.3 && likely < -0.5) &&
      !(silent > 0.15 && INVENTED.test(plain));
    (good ? sure : doubt).push(text);
  }
  const result: Heard = { text: sure.join(" ") };
  if (doubt.length > 0) result.doubt = doubt.join(" ");
  return result;
}
