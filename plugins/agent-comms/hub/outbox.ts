// What has to reach somebody exactly once: words, comments, messages.
// It is on disk before it is sent, and stays there until it is confirmed.
// If it may have been sent before without being confirmed, it is sent again with `repeated`.
import type { Frame } from "./frames";
import type { LinesFile } from "./lines-file";

/** So long a message waits for its receiver. */
export const MESSAGE_WAITS_MS = 24 * 60 * 60 * 1000;

export interface Item {
  key: string;
  at: number;
  frame: Frame;
  /** Whom it is for, where one file serves several. */
  to?: string;
  sent: boolean;
  /** The connection it was sent on last. */
  on?: object;
  /** It had been sent before that. */
  repeated?: boolean;
}

export class Outbox {
  private items = new Map<string, Item>();

  constructor(private readonly file: LinesFile) {}

  /** Takes the lines of the file and leaves those that belong to its owner. */
  load(lines: Frame[]): void {
    for (const line of lines) {
      const key = String(line.key);
      if (line.op === "add")
        this.items.set(key, {
          key,
          at: Number(line.at),
          frame: line.frame as Frame,
          sent: line.sent === true,
          ...(typeof line.to === "string" ? { to: line.to } : {}),
        });
      const item = this.items.get(key);
      if (line.op === "sent" && item) item.sent = true;
      if (line.op === "ack") this.items.delete(key);
    }
  }

  lines(): Frame[] {
    return [...this.items.values()].map(({ key, at, frame, to, sent }) => ({
      op: "add",
      key,
      at,
      frame,
      to,
      sent,
    }));
  }

  /** `once` goes into the same line, so that a kill can't separate the frame from what makes it known. */
  add(key: string, at: number, frame: Frame, to?: string, once?: string | object): Item {
    const item: Item = { key, at, frame, sent: false, ...(to ? { to } : {}) };
    this.file.add({ op: "add", key, at, frame, to, once });
    this.items.set(key, item);
    return item;
  }

  /** Sends, in order, everything this connection has not had yet, up to the first item that must wait. */
  deliver(
    connection: object,
    send: (frame: Frame) => void,
    to?: string,
    waits: (item: Item) => boolean = () => false,
  ): void {
    for (const item of this.items.values()) {
      if (item.on === connection || item.to !== to) continue;
      if (waits(item)) return;
      const repeated = item.sent;
      item.repeated = repeated;
      if (!item.sent) this.file.add({ op: "sent", key: item.key });
      item.sent = true;
      item.on = connection;
      send(repeated ? { ...item.frame, repeated: true } : item.frame);
    }
  }

  /** Whether this connection gets it, or has got it, as something that was sent before. */
  isRepeated(key: string, connection: object | undefined): boolean {
    const item = this.items.get(key);
    if (!item?.sent) return false;
    return item.repeated === true || connection === undefined || item.on !== connection;
  }

  get size(): number {
    return this.items.size;
  }

  get(key: string): Item | undefined {
    return this.items.get(key);
  }

  confirm(key: string): Item | undefined {
    const item = this.items.get(key);
    if (!item) return undefined;
    this.file.add({ op: "ack", key });
    this.items.delete(key);
    return item;
  }

  /** Removes and returns what is older than `before`. */
  expire(before: number): Item[] {
    const old = [...this.items.values()].filter((item) => item.at < before);
    for (const item of old) this.confirm(item.key);
    return old;
  }

  all(): Item[] {
    return [...this.items.values()];
  }
}
