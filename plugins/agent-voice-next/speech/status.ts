import type { Send } from "./frames.ts";

export type Part = "hearing" | "voice";
type State = "starting" | "ready" | "down";
/** What is in use now. The page shows a fallback for exactly `whisper`. */
export type Uses = { engine?: "parakeet" | "whisper"; voice?: string };

/** What the page shows about speech, for each half on its own. One frame each time it changes. */
export class Status {
  private readonly parts: Record<Part, { state: State; text: string; sent: string }>;

  constructor(
    private readonly to: Send,
    /** A fault in the settings; the standard is used then. It is shown as long as this runs. */
    private readonly fault = "",
    private readonly uses: Uses = {},
  ) {
    const start = () => ({ state: "starting" as State, text: "", sent: "" });
    this.parts = { hearing: start(), voice: start() };
  }

  /** `text`: why the second choice is in use. Without it all is well. */
  ready(part: Part, text = "") {
    this.set(part, "ready", text);
  }

  down(part: Part, text: string) {
    this.set(part, "down", text);
  }

  /** Changes only the text, and only while the part is ready. What is down stays down. */
  says(part: Part, text: string) {
    if (this.parts[part].state === "ready") this.set(part, "ready", text);
  }

  /** Goes out with the next state. */
  use(now: Uses) {
    Object.assign(this.uses, now);
  }

  /** For a hub that is new. */
  send() {
    for (const part of ["hearing", "voice"] as const) this.tell(part);
  }

  private set(part: Part, state: State, text: string) {
    const one = this.parts[part];
    one.state = state;
    one.text = text;
    if (JSON.stringify(this.frame(part)) !== one.sent) this.tell(part);
  }

  private tell(part: Part) {
    const frame = this.frame(part);
    this.parts[part].sent = JSON.stringify(frame);
    this.to(frame);
  }

  private frame(part: Part) {
    const { state, text } = this.parts[part];
    const words = [part === "hearing" ? this.fault : "", text].filter(Boolean).join(" ");
    const { engine, voice } = this.uses;
    const used = part === "hearing" ? { engine } : { voice };
    return {
      type: "speech.state",
      part,
      state,
      ...(Object.values(used)[0] ? used : {}),
      ...(words ? { text: words } : {}),
    };
  }
}
