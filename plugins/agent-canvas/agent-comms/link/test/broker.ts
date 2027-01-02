// A meeting point on this Mac, for tests. It keeps a record of all that a broker can see.
import {
  CONNACK,
  CONNECT,
  decodePublish,
  decodeText,
  encodePacket,
  encodePublish,
  PacketReader,
  PINGREQ,
  PINGRESP,
  PUBLISH,
  SUBACK,
  SUBSCRIBE,
} from "../common/mqtt";
import { step } from "./trail";

interface Client {
  reader: PacketReader;
  topics: Set<string>;
  /** The first topic is the one that counts, the second is for its texts to itself. */
  main?: string;
  own?: string;
}

export function startBroker(port = 0) {
  const seen: { topic: string; payload: string }[] = [];
  /** The topic of each client that asked for a sign of life. */
  const pings: string[] = [];
  /** When a client asked with a text to itself whether it still gets something, by its first topic. */
  const echoes: { at: number; topic: string }[] = [];
  let silent = false;
  let losesAnswers = false;
  /** What becomes of a client's text to itself. */
  let ownTexts: "deliver" | "drop" | number = "deliver";
  const clients = new Set<Bun.ServerWebSocket<Client>>();
  const deliver = (topic: string, payload: string) => {
    if (losesAnswers && topic.includes("/down/")) return;
    for (const client of clients) {
      if (client.data.topics.has(topic)) client.send(encodePublish(topic, payload));
    }
  };
  const server = Bun.serve<Client>({
    hostname: "127.0.0.1",
    port,
    fetch(request, self) {
      const data = { reader: new PacketReader(), topics: new Set<string>() };
      const headers = { "Sec-WebSocket-Protocol": "mqtt" };
      if (self.upgrade(request, { data, headers })) return undefined;
      return new Response("mqtt only", { status: 400 });
    },
    websocket: {
      open: (client) => void clients.add(client),
      close: (client) => void clients.delete(client),
      message(client, bytes) {
        if (silent) return;
        for (const packet of client.data.reader.add(new Uint8Array(bytes as Buffer))) {
          if (packet.type === CONNECT) client.send(encodePacket(CONNACK, 0, new Uint8Array(2)));
          if (packet.type === PINGREQ) {
            if (client.data.main) pings.push(client.data.main);
            client.send(encodePacket(PINGRESP, 0));
          }
          if (packet.type === SUBSCRIBE) {
            const wanted: string[] = [];
            for (let at = 2; at < packet.body.length;) {
              const { text, end } = decodeText(packet.body, at);
              wanted.push(text);
              at = end + 1; // The byte for the quality.
            }
            for (const topic of wanted) client.data.topics.add(topic);
            [client.data.main, client.data.own] = wanted;
            step(`meeting point: somebody listens ${wanted[0]!.split("/")[2]}`);
            const id = packet.body.slice(0, 2);
            client.send(encodePacket(SUBACK, 0, id, new Uint8Array(wanted.length)));
          }
          if (packet.type === PUBLISH) {
            const message = decodePublish(packet);
            const readers = [...clients].filter(({ data }) =>
              data.topics.has(message.topic),
            ).length;
            step(
              `meeting point: message ${message.topic.split("/")[2]}, ${message.payload.length} ` +
                `characters, ${readers} listening`,
            );
            if (message.topic === client.data.own) {
              echoes.push({ at: Date.now(), topic: client.data.main! });
              if (ownTexts === "drop") continue;
              if (typeof ownTexts === "number") {
                setTimeout(() => deliver(message.topic, message.payload), ownTexts);
                continue;
              }
            } else seen.push(message);
            deliver(message.topic, message.payload);
          }
        }
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}/mqtt`,
    port: server.port!,
    seen,
    pings,
    echoes,
    deliver,
    /** How many topics somebody listens to. */
    topics: () => [...clients].filter(({ data }) => data.main).length,
    /** Like a connection that has died without anybody saying so. New ones work. */
    fallSilent: async () => {
      silent = true;
      const before = new Set(clients);
      while ([...before].some((client) => clients.has(client))) await Bun.sleep(20);
      silent = false;
    },
    /** It forgets who listens to what, and still answers each question for a sign of life. */
    forget: () => {
      for (const { data } of clients) data.topics.clear();
    },
    /** A client's texts to itself: as usual, not at all, or so many ms late. */
    ownTexts: (how: typeof ownTexts) => void (ownTexts = how),
    /** What goes to a page gets lost. */
    loseAnswers: (lose: boolean) => void (losesAnswers = lose),
    stop: () => server.stop(true),
  };
}
