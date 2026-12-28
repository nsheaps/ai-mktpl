// Lets one device fetch one picture from this Mac, for a short time.
import type { Picture } from "./picture.ts";

export type Served = {
  url: string;
  /** The device has asked for the picture. */
  fetched: Promise<void>;
  /** Lets a running answer finish, for at most `ms`, then stops listening. Whether it finished. */
  close(ms: number): Promise<boolean>;
};

const plainAddress = (address = "") => address.replace(/^::ffff:/i, "");

/** Listens only at `own`, and answers only `device`, and only at one random address. */
export function serve(picture: Picture, own: string, device: string): Served {
  const path = `/${crypto.randomUUID()}`;
  const { promise: fetched, resolve } = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: plainAddress(own),
    port: 0,
    fetch(request, server) {
      const from = plainAddress(server.requestIP(request)?.address);
      if (from !== plainAddress(device) || new URL(request.url).pathname !== path)
        return new Response(null, { status: 404 });
      if (request.method === "GET") resolve();
      return new Response(picture.bytes, {
        headers: {
          "content-type": picture.type,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          connection: "close",
        },
      });
    },
  });
  return {
    url: `http://${server.hostname}:${server.port}${path}`,
    fetched,
    async close(ms) {
      const finished = server.stop().then(() => true);
      const whole = await Promise.race([finished, Bun.sleep(ms).then(() => false)]);
      await server.stop(true);
      return whole;
    },
  };
}
