import type { TranscribeModel } from "transcribe-cpp";
import { words } from "./echo.ts";
import type { Heard, Recogniser } from "./engine.ts";
import { floats, LIMIT_MS, load } from "./parakeet.ts";

type Model = Pick<TranscribeModel, "transcribe" | "dispose">;

/** Nobody waits longer for Vietnamese. A piece normally takes under 0.2 seconds. */
const PATIENCE_MS = 1000;
/** Too slow so many times in a row, and it is left out until speech starts again. */
const MOST_SLOW = 3;
/** The library leaves `language` empty for this model, so its marks in the text are needed. */
const MARK = /<([a-z]{2,3})-[A-Za-z]{2,4}>/g;
/** Letters that of all its languages only Vietnamese has. "Yes" came without a mark. */
const LETTERS = /[ơưảạấầẩẫậắằẳẵặẻẽẹếềểễệỉịỏọốồổỗộớờởỡợủụứừửữựỳỵỷỹ]/i;

/**
 * Parakeet for English as ever, and beside it Nemotron 3.5 ASR (OpenMDW-1.1), whose text counts
 * only if it is Vietnamese. Whatever goes wrong with Nemotron, Parakeet's answer is there.
 */
export class WithVietnamese implements Recogniser {
  /**
   * Whether a reply plays right now. Then Parakeet answers alone, because every look has to be
   * quick there: how often the listener looks depends on it, and "wait" is heard in few of them.
   */
  replying: () => boolean = () => false;

  private loading?: Promise<void>;
  private model?: Model;
  private slow = 0;
  private off = false;
  private busy = false; // one that was too slow is still at it
  private down = false;

  constructor(
    private readonly english: Recogniser,
    private readonly file: string,
    /** Gets the reason while only English is understood, and nothing when that is over. */
    private readonly told: (why: string) => void,
    private readonly open: (file: string) => Promise<Model> = (file) => load(file, "Nemotron"),
    private readonly patience = PATIENCE_MS,
  ) {}

  get sure() {
    return this.english.sure;
  }

  async recognise(pcm: Int16Array): Promise<Heard> {
    this.loading ??= this.load(); // nobody waits for that
    if (this.replying()) return this.english.recognise(pcm);
    const text = this.vietnamese(pcm);
    const heard = await this.english.recognise(pcm);
    const late = this.wait();
    const other = await Promise.race([text, late.over]);
    late.stop();
    if (other === undefined) {
      if (++this.slow >= MOST_SLOW) this.off = true;
      this.fail("Nemotron takes too long.");
    }
    return other ? { text: other } : heard;
  }

  async close() {
    this.off = true;
    await Promise.all([this.english.close(), this.loading]);
    this.model?.dispose();
    this.model = undefined;
  }

  private async load() {
    try {
      this.model = await this.open(this.file);
    } catch (error) {
      this.off = true;
      this.fail(error instanceof Error ? error.message : "Nemotron can't be started.");
    }
  }

  /** Empty if it isn't Vietnamese. Never throws. */
  private async vietnamese(pcm: Int16Array): Promise<string> {
    if (!this.model || this.off || this.busy) return "";
    this.busy = true;
    const from = performance.now();
    try {
      const { text } = await this.model.transcribe(floats(pcm), {
        language: "auto",
        keepSpecialTags: true,
        signal: AbortSignal.timeout(LIMIT_MS),
      });
      if (performance.now() - from < this.patience) this.slow = 0;
      if (this.down && !this.off) {
        this.down = false;
        this.told("");
      }
      return onlyVietnamese(text);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : "Nemotron failed.");
      return "";
    } finally {
      this.busy = false;
    }
  }

  private fail(why: string) {
    if (this.down) return;
    this.down = true;
    this.told(why);
  }

  private wait() {
    let timer: ReturnType<typeof setTimeout>;
    const over = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), this.patience);
    });
    return { over, stop: () => clearTimeout(timer) };
  }
}

/** The text without its marks, or nothing if they or the letters say that it isn't Vietnamese. */
export function onlyVietnamese(raw: string): string {
  const marks = [...raw.matchAll(MARK)].map(([, language]) => language);
  const text = raw.replace(MARK, " ").normalize("NFC").replace(/\s+/g, " ").trim();
  const is = marks.length > 0 ? marks.includes("vi") : LETTERS.test(text);
  return is && words(text).length > 0 ? text : "";
}
