/** Connection to the hub: one JSON frame per line on a socket. Connects again by itself. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { ownEnv } from "./env.ts";
import { baseDir, socketPath } from "./store.ts";
import { BUILD } from "./version.ts";

export type Frame = { v?: number; type: string; id?: string; re?: string; [key: string]: any };
export const MAX_FRAME = 1024 * 1024;

export class HubError extends Error {
  constructor(
    readonly code: string,
    text: string,
    readonly frame?: Frame,
  ) {
    super(text);
  }
}

type Options = {
  role: "session" | "watch";
  session: () => object;
  version: string;
  /** Start the hub if nobody else does. */
  startHub?: boolean;
  onFrame: (frame: Frame) => void;
  /** After `hello` was answered, on every new connection. */
  onReady?: () => void | Promise<void>;
  onDown?: () => void;
  /** The formats don't fit; there is no point in trying again. */
  onRefused?: (text: string) => void;
};

const DELAYS = [200, 500, 1000, 2000];

export class HubClient {
  ready = false;
  everReady = false;
  private socket?: Socket;
  private stopped = true;
  private tries = 0;
  /** How often the hub was there but did not answer: then the pauses grow, up to half a minute. */
  private slow = 0;
  private lastStart = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private nextId = 1;
  private waiting = new Map<string, { ok: (f: Frame) => void; no: (e: HubError) => void }>();

  constructor(private readonly o: Options) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.tries = 0;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.socket?.end();
    this.down();
  }

  /** Gives up this connection and makes a new one. */
  again() {
    this.socket?.destroy();
  }

  send(frame: Frame): boolean {
    // Before the hub has answered `hello`, it takes nothing else.
    if (!this.socket || this.socket.destroyed) return false;
    if (!this.ready && frame.type !== "hello") return false;
    this.socket.write(JSON.stringify({ v: 1, ...frame }) + "\n");
    return true;
  }

  request(frame: Frame, ms = 10_000): Promise<Frame> {
    const id = String(this.nextId++);
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        no(new HubError("timeout", "The hub did not answer."));
      }, ms);
      const done =
        <T>(f: (x: T) => void) =>
        (x: T) => {
          clearTimeout(timer);
          this.waiting.delete(id);
          f(x);
        };
      this.waiting.set(id, { ok: done(ok), no: done(no) });
      if (!this.send({ ...frame, id })) {
        this.waiting
          .get(id)!
          .no(new HubError("not-connected", "There is no connection to the hub."));
      }
    });
  }

  private connect() {
    const socket = createConnection(socketPath());
    const decoder = new StringDecoder("utf8");
    let rest = "";
    this.socket = socket;
    socket.on("connect", () => void this.hello(socket));
    socket.on("data", (data) => {
      const parts = (rest + decoder.write(data as Buffer)).split("\n");
      rest = parts.pop()!;
      if (rest.length > MAX_FRAME) rest = "";
      for (const line of parts) this.receive(line);
    });
    socket.on("error", () => {}); // "close" follows
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.down();
      if (this.stopped) return;
      if (this.o.startHub) this.startHub();
      const pause = DELAYS[Math.min(this.tries++, 3)]!;
      this.timer = setTimeout(() => this.connect(), pause * 2 ** Math.min(this.slow, 4));
    });
  }

  private async hello(socket: Socket) {
    try {
      const { role, version } = this.o;
      const session = this.o.session();
      await this.request({ type: "hello", role, version, buildName: BUILD, session });
      this.ready = this.everReady = true;
      await this.o.onReady?.();
      this.tries = this.slow = 0;
    } catch (e) {
      if (e instanceof HubError && e.code === "version") {
        this.stopped = true;
        this.o.onRefused?.(e.message);
      } else if (e instanceof HubError && e.code === "timeout") this.slow++;
      socket.destroy();
    }
  }

  private receive(line: string) {
    let frame: Frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof frame?.type !== "string") return;
    if (frame.type !== "ok" && frame.type !== "error") return this.o.onFrame(frame);
    const waiting = this.waiting.get(String(frame.re));
    if (frame.type === "ok") waiting?.ok(frame);
    else waiting?.no(new HubError(String(frame.code), String(frame.text ?? ""), frame));
  }

  private down() {
    const was = this.ready;
    this.ready = false;
    for (const w of [...this.waiting.values()]) {
      w.no(new HubError("connection-lost", "The connection to the hub was lost."));
    }
    if (was) this.o.onDown?.();
  }

  /** At most every five seconds. A second hub ends by itself, so starting one too many is harmless. */
  private startHub() {
    if (Date.now() - this.lastStart < 5000) return;
    const command = hubCommand();
    if (!command) return; // agent-comms may still be writing its file; the next try looks again
    this.lastStart = Date.now();
    this.tries = 0;
    const child = spawn(command[0]!, command.slice(1), {
      detached: true,
      stdio: "ignore",
      cwd: baseDir(),
      env: ownEnv(),
    });
    child.on("error", () => {});
    child.unref();
  }
}

export function hubCommand(): string[] | undefined {
  const own = process.env.AGENT_COMMS_HUB;
  if (own) return [process.execPath, "--no-install", own];
  try {
    const { command } = JSON.parse(readFileSync(join(baseDir(), "start.json"), "utf8"));
    const good = Array.isArray(command) && command.length > 0;
    if (good && command.every((c: unknown) => typeof c === "string")) return command;
  } catch {
    // Not there yet.
  }
}
