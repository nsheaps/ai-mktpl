// The connection to the hub: one JSON frame per line on its socket, back by itself.
import type { Socket } from "bun";
import type { Frame } from "../common/channel";

const MAX_LINE = 1024 * 1024;
const RETRY_MS = [200, 500, 1000, 2000];

export interface HubEvents {
  /** The hub has accepted our hello. */
  ready: () => void;
  frame: (frame: Frame) => void;
  down: () => void;
}

export class HubConnection {
  private socket: Socket | null = null;
  private ready = false;
  private closed = false;
  private failures = 0;
  private waiting = new Uint8Array(0);
  private timer: ReturnType<typeof setTimeout> | undefined;
  downSince = Date.now();

  constructor(
    private readonly path: string,
    private readonly version: string,
    private readonly events: HubEvents,
  ) {
    void this.open();
  }

  get online(): boolean {
    return this.ready;
  }

  send(frame: Frame): boolean {
    if (!this.ready) return false;
    return this.write(frame);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.socket?.end();
    this.socket = null;
    this.ready = false;
  }

  private write(frame: Frame): boolean {
    const line = Buffer.from(`${JSON.stringify(frame)}\n`);
    if (line.length > MAX_LINE) return false;
    this.waiting = this.waiting.length > 0 ? Buffer.concat([this.waiting, line]) : line;
    this.flush();
    return true;
  }

  private flush(): void {
    if (!this.socket || this.waiting.length === 0) return;
    const written = Math.max(0, this.socket.write(this.waiting));
    this.waiting = this.waiting.subarray(written);
  }

  private async open(): Promise<void> {
    let rest = Buffer.alloc(0);
    try {
      const socket = await Bun.connect({
        unix: this.path,
        socket: {
          data: (from, bytes) => {
            rest = Buffer.concat([rest, bytes]);
            for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
              const line = rest.subarray(0, end).toString("utf8");
              rest = rest.subarray(end + 1);
              this.received(line);
            }
            if (rest.length > MAX_LINE) from.end();
          },
          drain: () => this.flush(),
          close: () => this.lost(),
          error: () => this.lost(),
        },
      });
      if (this.closed) {
        socket.end();
        return;
      }
      this.socket = socket;
      this.waiting = new Uint8Array(0);
      this.write({ v: 1, type: "hello", id: "1", role: "link", version: this.version });
    } catch {
      this.again();
    }
  }

  private received(line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (frame === null || typeof frame !== "object") return;
    if (!this.ready && frame.type === "ok" && frame.re === "1") {
      this.ready = true;
      this.failures = 0;
      this.events.ready();
      return;
    }
    this.events.frame(frame);
  }

  private lost(): void {
    if (!this.socket) return;
    this.socket = null;
    if (this.ready) {
      this.ready = false;
      this.downSince = Date.now();
      this.events.down();
    }
    this.again();
  }

  private again(): void {
    if (this.closed) return;
    const wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!;
    this.timer = setTimeout(() => void this.open(), wait);
  }
}
