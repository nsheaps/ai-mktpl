// A stand-in for a Cast device: speaks the protocol at 127.0.0.1 and fetches pictures, shows nothing.
import { mkdtemp, rm } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { createServer, type Server, type TLSSocket } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "../src/connection.ts";
import type { Device } from "../src/devices.ts";
import { encode, type Message, Reader } from "../src/wire.ts";

type Behaviour = {
  /** Takes the connection and says nothing. */
  silent?: boolean;
  /** Starts the receiver but never fetches the picture. */
  fetches?: boolean;
  launches?: boolean;
  /** Somebody starts this just before our receiver. */
  between?: string;
  /** LAUNCH joins a receiver that somebody else has just started, with this in it. */
  joins?: string;
  /** Added to what the device says of itself. */
  about?: object;
  /** Refuses to say what runs on it, or what its receiver has loaded. */
  refuses?: "device" | "media";
  /** It doesn't name the address of what it has loaded, only its number. */
  nameless?: boolean;
  /** Not even the number. */
  numberless?: boolean;
  /** Somebody is just loading something: this address, or one that it doesn't name. */
  loading?: string | true;
  /** The receiver doesn't say what it has loaded. */
  mute?: boolean;
  /** Asks for the picture, but reads only its beginning. */
  stalls?: boolean;
  /** While the picture should be fetched, somebody else loads this. */
  overtakes?: string;
  loads?: boolean;
  /** LAUNCH leaves a session of the same receiver as it is. */
  keeps?: boolean;
  /** Fetches the picture and then can't show it. */
  black?: boolean;
};

/** How our own page and the program on the Mac talk. */
const OWN = "urn:x-cast:agent-canvas";

export class StandIn {
  app: App | undefined;
  /** What the receiver has loaded. */
  media: string | undefined;
  /** Counted up at each LOAD, as by a real receiver. */
  number = 1;
  fetched: { status: number; type: string | null; bytes: Uint8Array } | undefined;
  /** As a real TV says it: LOADING, then PAUSED once it has fetched the picture a second time. */
  playerState = "PAUSED";
  /** The kinds of messages that change something. */
  readonly changes: string[] = [];
  /** What our own page was told. */
  readonly heard: string[] = [];
  pongs = 0;
  private launched = 0;
  private stalled: Socket | undefined;
  private readonly sockets = new Set<TLSSocket>();

  private constructor(
    private readonly server: Server,
    readonly behaviour: Behaviour,
  ) {}

  static async start(behaviour: Behaviour = {}): Promise<StandIn> {
    const server = createServer(await certificate());
    const device = new StandIn(server, behaviour);
    server.on("secureConnection", (socket) => device.connected(socket));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    return device;
  }

  get device(): Device {
    const { port } = this.server.address() as { port: number };
    const about = { id: "stand-in", name: "Example TV", model: "Example", kind: "screen" } as const;
    return { ...about, address: "127.0.0.1", port };
  }

  /** Somebody else's app. */
  runs(appId: string, displayName: string, more: Partial<App> = {}): void {
    this.app = { appId, displayName, sessionId: "theirs", transportId: "theirs", ...more };
  }

  /** Somebody else puts a film into the receiver that is there. */
  filmed(): void {
    this.number++;
    this.media = "http://192.0.2.5/film.mp4";
  }

  /** Without being asked, to everybody connected. */
  sayStatus(): void {
    const status = { applications: this.app ? [this.app] : [] };
    this.sayToAll("receiver-0", "urn:x-cast:com.google.cast.receiver", {
      type: "RECEIVER_STATUS",
      requestId: 0,
      status,
    });
  }

  /** Our own page on the device says something. */
  sayFromPage(payload: object): void {
    this.sayToAll(this.app!.transportId, OWN, payload);
  }

  private sayToAll(source: string, namespace: string, payload: object): void {
    const text = JSON.stringify(payload);
    const data = encode({ source, destination: "sender-0", namespace, text });
    for (const socket of this.sockets) socket.write(data);
  }

  /** The network breaks off. The device itself goes on. */
  cut(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async end(): Promise<void> {
    this.stalled?.destroy();
    for (const socket of this.sockets) socket.destroy();
    await new Promise((done) => this.server.close(done));
  }

  /** Asks for the picture and then reads no further. */
  private async stall({ hostname, port, pathname }: URL): Promise<void> {
    const socket = connect(Number(port), hostname);
    this.stalled = socket;
    socket.on("error", () => {});
    await new Promise<void>((begun) => {
      socket.once("data", () => begun(void socket.pause()));
      socket.write(`GET ${pathname} HTTP/1.1\r\nHost: x\r\n\r\n`);
    });
  }

  private async fetchAgain(url: string): Promise<void> {
    const answer = await fetch(url).catch(() => undefined);
    if (answer?.ok) this.playerState = "PAUSED"; // Otherwise it stays black.
  }

  private connected(socket: TLSSocket): void {
    this.sockets.add(socket);
    socket.on("error", () => {});
    const reader = new Reader();
    socket.on("data", (piece: Buffer) => {
      for (const message of reader.read(piece)) void this.answer(socket, message);
    });
  }

  private async answer(socket: TLSSocket, message: Message): Promise<void> {
    if (this.behaviour.silent) return;
    if (message.namespace === OWN) return void this.heard.push(message.text);
    const { type, requestId, appId, sessionId, media } = JSON.parse(message.text);
    const say = (payload: object, namespace = message.namespace) => {
      const data = encode({
        source: message.destination,
        destination: message.source,
        namespace,
        text: JSON.stringify(payload),
      });
      // In two pieces, as a network may deliver it.
      socket.write(data.subarray(0, 7));
      socket.write(data.subarray(7));
    };
    const status = () => ({
      type: "RECEIVER_STATUS",
      requestId,
      status: {
        applications: this.app ? [this.app] : [],
        volume: { level: 1 },
        ...this.behaviour.about,
      },
    });
    const mediaStatus = () => ({
      type: "MEDIA_STATUS",
      requestId,
      status: this.behaviour.nameless
        ? [
            {
              playerState: "PLAYING",
              ...(!this.behaviour.numberless && { mediaSessionId: this.number }),
            },
          ]
        : this.behaviour.loading
          ? [
              {
                playerState: "IDLE",
                extendedStatus: {
                  playerState: "LOADING",
                  ...(this.behaviour.loading !== true && {
                    media: { contentId: this.behaviour.loading },
                  }),
                },
              },
            ]
          : this.behaviour.black && this.media
            ? [{ playerState: "IDLE", idleReason: "ERROR" }]
            : this.media
              ? [
                  {
                    media: { contentId: this.media },
                    playerState: this.playerState,
                    mediaSessionId: this.number,
                  },
                ]
              : [],
    });
    const forMedia = message.namespace.endsWith(".media");
    if (type === "PONG") this.pongs++;
    if (type === "CONNECT" && message.destination === "receiver-0")
      say({ type: "PING" }, "urn:x-cast:com.google.cast.tp.heartbeat");
    if (forMedia && this.behaviour.mute && type === "GET_STATUS") return;
    if (type === "GET_STATUS" && this.behaviour.refuses === (forMedia ? "media" : "device"))
      return say({ type: "INVALID_REQUEST", requestId, reason: "INVALID_COMMAND" });
    if (type === "GET_STATUS") say(forMedia ? mediaStatus() : status());
    if (["LAUNCH", "LOAD", "STOP"].includes(type)) this.changes.push(type);
    if (type === "LAUNCH") {
      if (this.behaviour.launches === false)
        return say({ type: "LAUNCH_ERROR", requestId, reason: "NOT_FOUND" });
      if (this.behaviour.between) {
        this.runs("EXAMPLE1", this.behaviour.between);
        say({ ...status(), requestId: 0 });
      }
      say({ type: "LAUNCH_STATUS", requestId, status: "USER_ALLOWED" });
      if (this.behaviour.keeps && this.app?.appId === appId) return say(status());
      const id = `ours-${++this.launched}`;
      this.app = { appId, displayName: "Default Media Receiver", sessionId: id, transportId: id };
      this.media = this.behaviour.joins;
      say(status());
    }
    if (type === "LOAD") {
      if (this.behaviour.loads === false) return say({ type: "LOAD_FAILED", requestId });
      if (this.behaviour.fetches !== false) {
        if (this.behaviour.stalls) {
          await this.stall(new URL(media.contentId));
          return say(mediaStatus());
        }
        const answer = await fetch(media.contentId);
        const kind = answer.headers.get("content-type");
        this.fetched = { status: answer.status, type: kind, bytes: await answer.bytes() };
        this.playerState = "LOADING";
        setTimeout(() => void this.fetchAgain(media.contentId), 100);
      }
      this.number++;
      this.media = this.behaviour.overtakes ?? media.contentId;
      say(mediaStatus());
    }
    if (type === "STOP") {
      if (sessionId === this.app?.sessionId) this.app = this.media = undefined;
      say(status());
    }
  }
}

let made: Promise<{ key: string; cert: string }> | undefined;

/** Made new for each run, so there is no key in the repository. */
function certificate() {
  return (made ??= (async () => {
    const folder = await mkdtemp(join(tmpdir(), "agent-cast-test-"));
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    const kind = ["-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=stand-in"];
    const openssl = Bun.spawn(["openssl", "req", ...kind, "-keyout", key, "-out", cert], {
      stderr: "ignore",
    });
    if ((await openssl.exited) !== 0) throw new Error("openssl made no certificate");
    const pair = { key: await Bun.file(key).text(), cert: await Bun.file(cert).text() };
    await rm(folder, { recursive: true });
    return pair;
  })());
}
