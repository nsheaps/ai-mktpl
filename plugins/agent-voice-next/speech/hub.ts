import { connect, type Socket } from "node:net";
import { BadFrame, type Frame, Lines, parseFrame, type Send } from "./frames.ts";
import type { Note } from "./log.ts";

const AGAIN_MS = [200, 500, 1000, 2000];
/** Without a hub nobody needs this process, and it holds a model in memory. */
const ALONE_MS = 10 * 60_000;

export type HubOptions = {
  socket: string;
  version: string;
  onFrame: (frame: Frame) => void;
  /** After each hello. `fresh`: this hub knows nothing of what was before. */
  onHub: (fresh: boolean) => void;
  note?: Note;
  againMs?: number[];
  aloneMs?: number;
};

/** The connection to the hub. It comes back by itself until this process is not needed any more. */
export class Hub {
  /** Resolves with the reason when this process should end. */
  readonly over: Promise<string>;
  private finish!: (why: string) => void;
  private socket?: Socket;
  private boot?: string;
  private greeted = false;
  private ended = false;
  private tries = 0;
  private waiting: object[] = [];
  private alone = Date.now();

  constructor(private readonly o: HubOptions) {
    this.over = new Promise((resolve) => (this.finish = resolve));
    this.connect();
  }

  readonly send: Send = (frame) => {
    if (this.greeted) this.write(frame);
    // The same hub may come back, and it doesn't send sound again that this process has had. A
    // new one does, and then these are thrown away. Sound of a reply is not kept: it was cut.
    else if (/^(heard|audio)\./.test(frame.type)) this.waiting.push(frame);
  };

  get connected() {
    return this.greeted;
  }

  close(why = "closed") {
    if (this.ended) return;
    this.ended = true;
    this.socket?.end();
    this.finish(why);
  }

  private write(frame: object) {
    this.socket?.write(`${JSON.stringify({ v: 1, ...frame })}\n`);
  }

  private connect() {
    const socket = connect(this.o.socket);
    const lines = new Lines();
    this.socket = socket;
    socket.on("connect", () =>
      this.write({ type: "hello", id: "1", role: "speech", version: this.o.version }),
    );
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const line of lines.push(chunk)) this.take(line);
      } catch (error) {
        this.refuse(error);
        socket.destroy(); // over 1 MiB: where the next frame begins is not known
      }
    });
    socket.on("error", () => {}); // `close` follows
    socket.on("close", () => this.lost());
  }

  private take(line: string) {
    if (this.ended) return;
    try {
      const frame = parseFrame(line);
      if (frame.type === "replaced") return this.close("replaced");
      if (this.greeted) return this.o.onFrame(frame);
      if (frame.re !== "1") return;
      if (frame.type === "error") return this.close(`refused-${String(frame.code)}`);
      if (frame.type !== "ok") return;
      const boot = String(frame.boot);
      const fresh = boot !== this.boot;
      this.boot = boot;
      this.greeted = true;
      this.tries = 0;
      this.o.note?.("hub");
      const waiting = this.waiting.splice(0);
      if (!fresh) for (const one of waiting) this.write(one);
      this.o.onHub(fresh);
    } catch (error) {
      this.refuse(error);
      if (error instanceof BadFrame && error.code === "version") this.close("version");
    }
  }

  private refuse(error: unknown) {
    if (!(error instanceof BadFrame)) throw error;
    this.o.note?.("bad-frame", { code: error.code });
    const re = error.re === undefined ? {} : { re: error.re };
    this.write({ type: "error", ...re, code: error.code, text: error.message });
  }

  private lost() {
    if (this.ended) return;
    if (this.greeted) this.alone = Date.now();
    this.greeted = false;
    if (Date.now() - this.alone > (this.o.aloneMs ?? ALONE_MS)) return this.close("no-hub");
    const waits = this.o.againMs ?? AGAIN_MS;
    setTimeout(
      () => !this.ended && this.connect(),
      waits[Math.min(this.tries++, waits.length - 1)],
    );
  }
}
