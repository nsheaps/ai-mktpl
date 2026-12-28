/**
 * Tells the session that it is about to be restarted, and the hub when the session has dealt with that.
 * It is said only while the session is idle, in a message of its own, so that it begins a turn of its own.
 */
import { noteLine, restartLine } from "./format.ts";
import type { Frame } from "./hub-client.ts";
import { Receipts } from "./receipts.ts";
import type { Ev } from "./store.ts";

export class RestartNotice {
  private waiting?: string;
  private readonly receipts = new Receipts();

  constructor(
    private readonly print: (lines: string[]) => void,
    private readonly send: (frame: Frame) => void,
  ) {}

  take(f: Frame) {
    const id = String(f.restart);
    const status = this.receipts.status(receipt(id));
    if (f.type === "restart.soon") {
      if (status === "done") this.told(id);
      if (status === "new") this.waiting = id;
      return;
    }
    // Over. A session that has heard nothing of it doesn't have to know.
    if (this.waiting === id) this.waiting = undefined;
    if (status !== "new") this.print([noteLine(`The restart doesn't happen: ${f.why}.`)]);
  }

  event(e: Ev) {
    for (const { call } of this.receipts.event(e)) this.told(call);
  }

  /** `mayPrint`: the session is idle, and the line is out at once. */
  tick(mayPrint: boolean) {
    if (!this.waiting || !mayPrint) return;
    const id = this.waiting;
    this.waiting = undefined;
    this.print([restartLine(id)]);
    this.receipts.printed(receipt(id));
  }

  private told(restart: string) {
    this.send({ type: "restart.told", restart });
  }
}

/** The id stands in the place of the call, so that no answer in the call can count for it. */
const receipt = (id: string) => ({ call: id, seq: 1 });
