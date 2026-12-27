// Typing into the conversation.

import { type Call } from "./call.ts";
import { notTaken } from "./call-error.ts";
import { get, make, setText } from "./dom.ts";
import { icon, MessageBox, Returned } from "./message-box.ts";
import { loadDraft, saveDraft } from "./storage.ts";

const SQUARE = "M5 5h14v14H5z";

export class TypingView {
  private stop = make("button", { type: "button", class: "stop-reply" }, icon(SQUARE));
  private box: MessageBox;
  private waits = false;
  private returned = new Returned();

  constructor(
    private call: Call,
    sends: () => void,
  ) {
    this.box = new MessageBox({
      label: "Message",
      send: (text) => {
        this.say("");
        sends(); // Before the text is there, or the chat would jump to it.
        call.type(text);
      },
      changed: saveDraft,
    });
    this.box.text = loadDraft();
    this.stop.setAttribute("aria-label", "Stop the reply");
    this.stop.title = "Stop the reply";
    this.stop.hidden = true;
    this.stop.onclick = () => {
      call.stopReply();
      this.drawStop();
    };
    // Beside the send button, which stays where it is.
    this.box.element.querySelector("button")!.before(this.stop);
    get("typing").prepend(this.box.element);
    call.onTyped = (text, result) => {
      if (!(result instanceof Error)) {
        this.waits = result.waiting === true;
        return this.say(this.waits ? "Sent. It waits for the session." : "");
      }
      this.box.text = this.returned.add(text, this.box.text);
      saveDraft(this.box.text);
      const how = notTaken(result);
      this.say(how[0]!.toUpperCase() + how.slice(1));
    };
  }

  get halfWritten(): boolean {
    return this.box.text.trim() !== "";
  }

  drawStop(): void {
    const hidden = !this.call.sound.isPlaying;
    if (this.stop.hidden === hidden) return;
    // With the keyboard, the focus would be nowhere.
    if (hidden && this.stop.matches(":focus-visible")) this.box.field.focus();
    this.stop.hidden = hidden;
  }

  draw(): void {
    this.drawStop();
    if (this.waits && this.call.state?.session === "here") this.say("");
  }

  private say(text: string): void {
    if (!text) this.waits = false;
    setText(get("typing").querySelector<HTMLElement>(".sent")!, text);
  }
}
