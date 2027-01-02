// The small part of MQTT 3.1.1 that the meeting point needs, over a WebSocket:
// connect, subscribe, publish without confirmation, ping.
// https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html
export const CONNECT = 1;
export const CONNACK = 2;
export const PUBLISH = 3;
export const SUBSCRIBE = 8;
export const SUBACK = 9;
export const PINGREQ = 12;
export const PINGRESP = 13;

const MAX_PACKET = 256 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface Packet {
  type: number;
  flags: number;
  body: Uint8Array;
}

export function encodePacket(type: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const head = [(type << 4) | flags];
  let rest = length;
  do {
    const byte = rest % 128;
    rest = Math.floor(rest / 128);
    head.push(rest > 0 ? byte | 128 : byte);
  } while (rest > 0);
  const packet = new Uint8Array(head.length + length);
  packet.set(head);
  let at = head.length;
  for (const part of parts) {
    packet.set(part, at);
    at += part.length;
  }
  return packet;
}

export function encodeText(text: string): Uint8Array {
  const bytes = encoder.encode(text);
  const result = new Uint8Array(bytes.length + 2);
  result.set([bytes.length >> 8, bytes.length & 255]);
  result.set(bytes, 2);
  return result;
}

export function decodeText(body: Uint8Array, at: number): { text: string; end: number } {
  const end = at + 2 + ((body[at]! << 8) | body[at + 1]!);
  return { text: decoder.decode(body.subarray(at + 2, end)), end };
}

/** Collects bytes and gives whole packets; WebSocket messages need not match packets. */
export class PacketReader {
  private rest = new Uint8Array(0);
  /** Bytes still to come of a packet that is too large. */
  private skip = 0;

  /** A packet that is too large is left out: anybody can send one, and it must not cost the
   *  connection. */
  add(bytes: Uint8Array): Packet[] {
    if (this.skip > 0) {
      const skipped = Math.min(this.skip, bytes.length);
      this.skip -= skipped;
      bytes = bytes.subarray(skipped);
    }
    const all = new Uint8Array(this.rest.length + bytes.length);
    all.set(this.rest);
    all.set(bytes, this.rest.length);
    const packets: Packet[] = [];
    let start = 0;
    for (;;) {
      let length = 0;
      let at = start + 1;
      let shift = 0;
      let whole = false;
      while (at < all.length && shift <= 21) {
        const byte = all[at++]!;
        length += (byte & 127) << shift;
        shift += 7;
        if ((byte & 128) === 0) {
          whole = true;
          break;
        }
      }
      if (!whole && shift > 21) throw new Error("Not MQTT");
      if (whole && length > MAX_PACKET) {
        start = at + length;
        if (start <= all.length) continue;
        this.skip = start - all.length;
        start = all.length;
        break;
      }
      if (!whole || at + length > all.length) break;
      packets.push({
        type: all[start]! >> 4,
        flags: all[start]! & 15,
        body: all.slice(at, at + length),
      });
      start = at + length;
    }
    this.rest = all.slice(start);
    return packets;
  }
}

export function encodePublish(topic: string, payload: string): Uint8Array {
  return encodePacket(PUBLISH, 0, encodeText(topic), encoder.encode(payload));
}

export function decodePublish(packet: Packet): { topic: string; payload: string } {
  const { text, end } = decodeText(packet.body, 0);
  const withId = (packet.flags & 6) !== 0 ? 2 : 0;
  return { topic: text, payload: decoder.decode(packet.body.subarray(end + withId)) };
}

const KEEP_ALIVE_S = 60;
/** How often the time for the next question is looked at. */
const LOOK_MS = 5000;
const ANSWER_MS = 4000;
const RETRY_MS = [1000, 2000, 4000];
const CONNECT_TIMEOUT_MS = 10_000;

/** A broker can forget a subscription while it still answers. So each connection listens to a second,
 *  random topic too and sends texts there. The first topic is made from the code and must not show
 *  while nobody joins, because strangers may listen to everything on a public broker. A broker that
 *  loses only the first of the two isn't noticed. */
const random = () => crypto.randomUUID().replaceAll("-", "");
/** Slow isn't dead: after each time in vain it waits twice as long for a text, up to this. */
const MOST_PATIENCE_MS = 30_000;

/** How often a broker is asked. They are free services for everybody, so a text is sent through them
 *  often only while it matters. */
export interface Pace {
  /** For a sign of life, two bytes. */
  pingMs: number;
  /** Whether it still delivers: a text to a random topic. */
  echoMs: number;
}
/** Somebody is joining. */
export const JOINING: Pace = { pingMs: 5000, echoMs: 5000 };
/** Nobody is, but somebody may at any moment. */
export const WAITING: Pace = { pingMs: 10_000, echoMs: 30_000 };
/** The page is in the call. If that falls silent, the brokers are asked at once. */
export const IN_CALL: Pace = { pingMs: 30_000, echoMs: 30_000 };

/** Why a broker counts as gone. `no-delivery`: it answers, but what is sent to it doesn't arrive. */
export type Down = "closed" | "no-answer" | "no-delivery";

/** One broker: subscribes to one topic and comes back by itself until `close`. */
export class Broker {
  private socket: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private failures = 0;
  private lastReceived = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private keepAlive: ReturnType<typeof setInterval> | undefined;
  private answer: ReturnType<typeof setTimeout> | undefined;
  private openedAt = 0;
  private askedAt = 0;
  private echoedAt = 0;
  private echoTopic = "";
  /** The texts that haven't come back, with the time they were sent. */
  private readonly echoes = new Map<string, number>();
  private echoTimer: ReturnType<typeof setTimeout> | undefined;
  private patienceMs = ANSWER_MS;
  /** Texts have come back from this broker, on this connection or an earlier one. */
  private delivers = false;
  /** Connections that were given up because no text came back. */
  private vain = 0;
  private asksNoMore = false;

  constructor(
    private readonly url: string,
    private readonly topic: string,
    private readonly events: {
      message: (payload: string) => void;
      ready: () => void;
      down: (why: Down) => void;
      /** It never gives a text back, also not over a new connection, so it isn't asked for one. */
      noText?: () => void;
    },
    private readonly pace: () => Pace = () => WAITING,
  ) {
    this.open();
  }

  get online(): boolean {
    return this.ready;
  }

  publish(topic: string, payload: string): boolean {
    if (!this.ready) return false;
    this.socket!.send(encodePublish(topic, payload) as BufferSource);
    return true;
  }

  /** After a change of network a connection can be dead without anybody saying so, and a broker can
   *  forget a subscription while it still answers. This asks it for a sign of life and for a text
   *  to the random topic, and connects anew without them. If it is waiting before another try, it
   *  tries at once. */
  check(withEcho = true): void {
    if (this.closed) return;
    if (this.ready && withEcho) this.sendText();
    if (this.answer) return;
    if (!this.ready) {
      // One that has just begun gets its time, or many questions would keep it from ever ending.
      if (this.socket && Date.now() - this.openedAt < ANSWER_MS) return;
      this.drop();
      this.failures = 0;
      return this.open();
    }
    const asked = (this.askedAt = Date.now());
    this.socket!.send(encodePacket(PINGREQ, 0) as BufferSource);
    this.answer = setTimeout(() => {
      this.answer = undefined;
      if (this.lastReceived < asked) this.lost("no-answer");
    }, ANSWER_MS);
  }

  /** One can get lost, so it sends a second one before it gives the connection up. */
  private sendText(): void {
    this.echoedAt = Date.now();
    if (this.asksNoMore || this.echoTimer) return;
    const text = random();
    this.echoes.set(text, this.echoedAt);
    this.socket!.send(encodePublish(this.echoTopic, text) as BufferSource);
    this.echoTimer = setTimeout(() => {
      this.echoTimer = undefined;
      if (this.echoes.size < 2) return this.sendText();
      this.patienceMs = Math.min(this.patienceMs * 2, MOST_PATIENCE_MS);
      this.vain++;
      if (this.delivers || this.vain === 1) return this.lost("no-delivery");
      this.asksNoMore = true;
      if (this.vain === 2) this.events.noText?.();
    }, this.patienceMs);
  }

  private textBack(text: string): void {
    const sentAt = this.echoes.get(text);
    if (sentAt === undefined) return;
    this.delivers = true;
    this.patienceMs = Math.min(Math.max(2 * (Date.now() - sentAt), ANSWER_MS), MOST_PATIENCE_MS);
    this.endText();
  }

  private endText(): void {
    clearTimeout(this.echoTimer);
    this.echoTimer = undefined;
    this.echoes.clear();
  }

  private look(): void {
    const { pingMs, echoMs } = this.pace();
    const now = Date.now() + LOOK_MS / 2; // Timers aren't exact.
    if (now - this.echoedAt >= echoMs) this.check();
    else if (now - this.askedAt >= pingMs) this.check(false);
  }

  close(): void {
    this.closed = true;
    this.drop();
    clearTimeout(this.timer);
  }

  private open(): void {
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url, "mqtt");
    } catch {
      this.again();
      return;
    }
    this.socket = socket;
    this.openedAt = Date.now();
    socket.binaryType = "arraybuffer";
    const reader = new PacketReader();
    const current = (action: () => void) => () => {
      if (this.socket === socket) action();
    };
    this.timer = setTimeout(
      current(() => this.lost()),
      CONNECT_TIMEOUT_MS,
    );
    socket.onopen = current(() => {
      const client = `ac1-${crypto.randomUUID().slice(0, 18)}`;
      const options = new Uint8Array([4, 2, KEEP_ALIVE_S >> 8, KEEP_ALIVE_S & 255]);
      socket.send(
        encodePacket(CONNECT, 0, encodeText("MQTT"), options, encodeText(client)) as BufferSource,
      );
    });
    socket.onclose = current(() => this.lost());
    socket.onerror = current(() => this.lost());
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      try {
        for (const packet of reader.add(new Uint8Array(event.data as ArrayBuffer))) {
          this.handle(packet);
        }
      } catch {
        this.lost();
      }
    };
  }

  private handle(packet: Packet): void {
    this.lastReceived = Date.now();
    if (packet.type === CONNACK) {
      if (packet.body[1] !== 0) return this.lost();
      this.echoTopic = random();
      this.socket!.send(
        encodePacket(
          SUBSCRIBE,
          2,
          new Uint8Array([0, 1]),
          encodeText(this.topic),
          new Uint8Array([0]),
          encodeText(this.echoTopic),
          new Uint8Array([0]),
        ) as BufferSource,
      );
    } else if (packet.type === SUBACK) {
      if ((packet.body[2] ?? 128) >= 128) return this.lost();
      clearTimeout(this.timer);
      this.ready = true;
      this.failures = 0;
      this.asksNoMore = (packet.body[3] ?? 128) >= 128;
      this.keepAlive = setInterval(() => this.look(), LOOK_MS);
      this.askedAt = this.echoedAt = Date.now();
      this.events.ready();
    } else if (packet.type === PUBLISH) {
      const message = decodePublish(packet);
      if (message.topic === this.topic) this.events.message(message.payload);
      else if (message.topic === this.echoTopic) this.textBack(message.payload);
    }
  }

  private drop(): void {
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    clearInterval(this.keepAlive);
    clearTimeout(this.answer);
    this.answer = undefined;
    this.endText();
    clearTimeout(this.timer);
    socket?.close();
  }

  private lost(why: Down = "closed"): void {
    const wasReady = this.ready;
    this.drop();
    if (wasReady) this.events.down(why);
    this.again();
  }

  private again(): void {
    if (this.closed) return;
    const wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!;
    this.timer = setTimeout(() => this.open(), wait);
  }
}
