// One connection to a device: asks it what runs, starts and ends Google's own receiver.
import { connect, type TLSSocket } from "node:tls";
import type { Device } from "./devices.ts";
import { clean, Plain } from "./plain.ts";
import type { State } from "./state.ts";
import { encode, Reader } from "./wire.ts";

/** Google's Default Media Receiver, and the idle screen of older devices. */
export const RECEIVER = "CC1AD845";
const IDLE_SCREEN = "E8C28D3C";

const CONNECTION = "urn:x-cast:com.google.cast.tp.connection";
const HEARTBEAT = "urn:x-cast:com.google.cast.tp.heartbeat";
const PLATFORM = "urn:x-cast:com.google.cast.receiver";
const MEDIA = "urn:x-cast:com.google.cast.media";
const DEVICE = "receiver-0";
const US = "sender-0";
const SILENT_MS = 30_000;

export type App = {
  appId: string;
  sessionId: string;
  transportId: string;
  displayName?: string;
  isIdleScreen?: boolean;
};
type DeviceStatus = { applications?: App[]; isActiveInput?: boolean; isStandBy?: boolean };
type Content = { contentId?: string };
type Media = {
  /** Set by the receiver at each LOAD, and stands for this one. */
  mediaSessionId?: number;
  media?: Content;
  playerState?: string;
  idleReason?: string;
  /** While it is loading, `playerState` says IDLE and only this says LOADING. */
  extendedStatus?: { media?: Content };
};
/** Without an address if the receiver doesn't name it. */
export type Loaded = { url?: string; mediaSessionId?: number; loading?: boolean };
type Payload = {
  type?: string;
  requestId?: number;
  reason?: string;
  status?: DeviceStatus | Media[];
};
type Wait = {
  fits(payload: Payload): boolean;
  done(payload: Payload): void;
  fail(error: Error): void;
};

export class Connection {
  private readonly reader = new Reader();
  private readonly waits = new Set<Wait>();
  private last = 0;
  private readonly joined = new Set<string>();
  /** What else the device has named as running, also without being asked. */
  other: App | undefined;
  /** What we have started here, or want to. */
  private wanted = RECEIVER;
  /** Why it is over. Nothing that is asked after that gets an answer. */
  private broken: string | undefined;
  private kept: { app: App; namespace: string; heard(data: unknown): void } | undefined;
  private readonly ending = Promise.withResolvers<string>();
  /** Says why the app of `keep` is over, or the connection. */
  readonly over = this.ending.promise;

  private constructor(
    private readonly socket: TLSSocket,
    private readonly name: string,
    private readonly ms: number,
  ) {
    socket.on("data", (piece: Buffer) => this.arrived(piece));
    socket.on("error", () => this.lost());
    socket.on("close", () => this.lost());
    this.send(DEVICE, CONNECTION, { type: "CONNECT" });
  }

  static async open({ address, port, name }: Device, ms: number): Promise<Connection> {
    // A device's certificate is its own, so there is nothing to check it against.
    const socket = connect({ host: address, port, rejectUnauthorized: false });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    socket.once("secureConnect", resolve);
    socket.once("error", reject);
    const timer = setTimeout(reject, ms);
    try {
      await promise;
    } catch {
      socket.on("error", () => {});
      socket.destroy();
      throw new Plain(
        `"${name}" can't be reached. It may be asleep, and then it has to be turned on with its remote.`,
      );
    } finally {
      clearTimeout(timer);
    }
    return new Connection(socket, name, ms);
  }

  /** The Mac's address as seen from the device's network. */
  get ownAddress(): string {
    return this.socket.localAddress!;
  }

  close(): void {
    this.socket.end();
  }

  /** What runs on the device; nothing if it shows its idle screen. */
  async running(): Promise<App | undefined> {
    return (await this.state()).app;
  }

  /** `elsewhere`: the TV is off or shows another input. A device that doesn't tell counts as no. */
  async state(): Promise<State> {
    const answer = await this.request(DEVICE, PLATFORM, { type: "GET_STATUS" });
    const { type, status } = answer;
    if (type !== "RECEIVER_STATUS" || !status || Array.isArray(status))
      throw new Plain(`"${this.name}" doesn't say what it is running.`);
    // On another input somebody may be watching something that the device knows nothing of.
    const elsewhere = status.isActiveInput === false || status.isStandBy === true;
    const here = status.isActiveInput === true && !elsewhere;
    return { app: appOf(answer), elsewhere, here };
  }

  async launch(appId = RECEIVER, ms = this.ms): Promise<App> {
    this.wanted = appId;
    // The answer may first say that somebody has to agree, or not name the receiver yet.
    const requestId = ++this.last;
    const answer = this.wait(
      (payload) =>
        appOf(payload)?.appId === appId ||
        (payload.type === "LAUNCH_ERROR" && payload.requestId === requestId),
      ms,
    );
    this.send(DEVICE, PLATFORM, { type: "LAUNCH", appId, requestId });
    const app = appOf(await answer);
    if (app) return app;
    if (appId === RECEIVER) throw new Plain(`"${this.name}" didn't start Google's receiver.`);
    throw new Plain(
      `"${this.name}" didn't start the receiver ${appId}. Is the device registered with Google for it, and was it restarted afterwards?`,
    );
  }

  /** Stays with a receiver of our own: `heard` gets what it says, and `over` tells when it is gone. */
  keep(app: App, namespace: string, heard: (data: unknown) => void): void {
    this.kept = { app, namespace, heard };
    // A device asks every few seconds whether we are there, so silence means that it isn't.
    this.socket.setTimeout(SILENT_MS, () => this.socket.destroy());
    this.join(app);
  }

  /** To the receiver of `keep`. */
  tell(text: string): void {
    if (this.kept) this.send(this.kept.app.transportId, this.kept.namespace, text);
  }

  /** Returns the number that stands for it, if the receiver says it together with the address. */
  async load(app: App, url: string, contentType: string): Promise<number | undefined> {
    this.join(app);
    const media = { contentId: url, contentType, streamType: "NONE" };
    const answer = await this.request(app.transportId, MEDIA, {
      type: "LOAD",
      sessionId: app.sessionId,
      media,
      autoplay: true,
    });
    if (answer.type !== "MEDIA_STATUS") throw new Plain(`"${this.name}" refused the picture.`);
    if (!Array.isArray(answer.status)) return undefined;
    return answer.status.find(({ media }) => media?.contentId === url)?.mediaSessionId;
  }

  /** What the receiver has loaded or is just loading. */
  async loaded(app: App): Promise<Loaded[]> {
    this.join(app);
    const answer = await this.request(app.transportId, MEDIA, { type: "GET_STATUS" });
    if (answer.type !== "MEDIA_STATUS" || !Array.isArray(answer.status))
      throw new Plain(`"${this.name}" doesn't say what it is showing.`);
    return answer.status.flatMap(({ media, mediaSessionId, playerState, extendedStatus }) => [
      // One that has given up or ended, without an address, holds nobody's picture.
      ...(media || playerState !== "IDLE" ? [{ url: media?.contentId, mediaSessionId }] : []),
      ...(extendedStatus ? [{ url: extendedStatus.media?.contentId, loading: true }] : []),
    ]);
  }

  /** How the receiver says that it fares with this picture: PAUSED or PLAYING once it is up. */
  async fares(app: App, url: string, id: number | undefined): Promise<string> {
    const answer = await this.request(app.transportId, MEDIA, { type: "GET_STATUS" });
    if (answer.type !== "MEDIA_STATUS" || !Array.isArray(answer.status)) return "nothing";
    const one =
      answer.status.find(({ media }) => media?.contentId === url) ??
      answer.status.find(
        ({ media, mediaSessionId }) => !media && (id === undefined || mediaSessionId === id),
      );
    const { playerState = "nothing", idleReason } = one ?? {};
    return clean(idleReason ? `${playerState}, ${idleReason}` : playerState);
  }

  private join({ transportId }: App): void {
    if (this.joined.has(transportId)) return;
    this.joined.add(transportId);
    this.send(transportId, CONNECTION, { type: "CONNECT" });
  }

  async stop(app: App): Promise<void> {
    const { sessionId } = app;
    const answer = await this.request(DEVICE, PLATFORM, { type: "STOP", sessionId });
    if (answer.type !== "RECEIVER_STATUS" || appOf(answer)?.sessionId === sessionId)
      throw new Plain(`"${this.name}" didn't stop.`);
  }

  private request(destination: string, namespace: string, payload: object): Promise<Payload> {
    const requestId = ++this.last;
    const answer = this.wait((payload) => payload.requestId === requestId);
    this.send(destination, namespace, { ...payload, requestId });
    return answer;
  }

  private wait(fits: Wait["fits"], ms = this.ms): Promise<Payload> {
    if (this.broken) return Promise.reject(new Plain(this.broken));
    const { promise, resolve, reject } = Promise.withResolvers<Payload>();
    const wait: Wait = { fits, done: resolve, fail: reject };
    this.waits.add(wait);
    const timer = setTimeout(
      () => reject(new Plain(`"${this.name}" doesn't answer. It may be asleep.`)),
      ms,
    );
    return promise.finally(() => {
      clearTimeout(timer);
      this.waits.delete(wait);
    });
  }

  private send(destination: string, namespace: string, payload: object | string): void {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.socket.write(encode({ source: US, destination, namespace, text }));
  }

  private arrived(piece: Buffer): void {
    try {
      for (const { source, namespace, text } of this.reader.read(piece)) {
        const payload: Payload = JSON.parse(text || "{}");
        if (this.kept && namespace === this.kept.namespace) {
          if (source === this.kept.app.transportId) this.kept.heard(payload);
          continue;
        }
        if (namespace === HEARTBEAT && payload.type === "PING")
          this.send(source, HEARTBEAT, { type: "PONG" });
        const app = appOf(payload);
        if (app && app.appId !== this.wanted) this.other = app;
        if (this.kept && this.isGone(this.kept.app, source, namespace, payload))
          this.ending.resolve(`The page on "${this.name}" was closed.`);
        for (const wait of this.waits) if (wait.fits(payload)) wait.done(payload);
      }
    } catch {
      this.lost(`"${this.name}" sent something that isn't Cast.`);
      this.socket.destroy();
    }
  }

  private isGone(app: App, source: string, namespace: string, payload: Payload): boolean {
    if (namespace === CONNECTION) return payload.type === "CLOSE" && source === app.transportId;
    return payload.type === "RECEIVER_STATUS" && appOf(payload)?.sessionId !== app.sessionId;
  }

  private lost(why = `The connection to "${this.name}" broke off.`): void {
    this.broken ??= why;
    this.ending.resolve(why);
    for (const wait of this.waits) wait.fail(new Plain(why));
  }
}

function appOf({ type, status }: Payload): App | undefined {
  if (type !== "RECEIVER_STATUS" || Array.isArray(status)) return undefined;
  const found = status?.applications?.find((app) => !app.isIdleScreen && app.appId !== IDLE_SCREEN);
  return found && { ...found, displayName: clean(String(found.displayName ?? "")) };
}
