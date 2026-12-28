// The meeting point: sealed messages on several public brokers at once.
// It is only used to connect. Everything else goes directly between the two sides.
import { type Keys, seal, unseal } from "./keys";
import { Broker, type Down, type Pace } from "./mqtt";

export const DEFAULT_BROKERS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
];
export const DEFAULT_STUN = ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"];

export const upTopic = (keys: Keys) => `ac1/${keys.topic}/up`;
export const downTopic = (keys: Keys, page: string) => `ac1/${keys.topic}/down/${page}`;

export interface Meeting {
  /** Number of brokers that are connected now. */
  online(): number;
  publish(topic: string, message: object): Promise<void>;
  /** Finds out whether the brokers are still there, and connects anew where they are not. */
  check(): void;
  close(): void;
}

export function openMeeting(options: {
  brokers: string[];
  keys: Keys;
  topic: string;
  message: (message: Record<string, unknown>) => void;
  /** A broker was connected or lost: how many are there now, which one it was, and why. */
  change?: (online: number, broker: number, why?: Down | "no-text") => void;
  /** How often the brokers are asked for a sign of life now. */
  pace?: () => Pace;
}): Meeting {
  const { keys, topic } = options;
  let closed = false;
  const online = () => brokers.filter((broker) => broker.online).length;
  const brokers: Broker[] = [];
  for (const [n, url] of options.brokers.entries()) {
    brokers.push(
      new Broker(
        url,
        topic,
        {
          ready: () => options.change?.(online(), n + 1),
          down: (why) => options.change?.(online(), n + 1, why),
          noText: () => options.change?.(online(), n + 1, "no-text"),
          message: async (payload) => {
            const message = await unseal(keys.seal, topic, payload);
            if (message && !closed) options.message(message);
          },
        },
        options.pace,
      ),
    );
  }
  return {
    online,
    async publish(to, message) {
      const payload = await seal(keys.seal, to, message);
      if (!closed) for (const broker of brokers) broker.publish(to, payload);
    },
    check() {
      for (const broker of brokers) broker.check();
    },
    close() {
      closed = true;
      for (const broker of brokers) broker.close();
    },
  };
}
