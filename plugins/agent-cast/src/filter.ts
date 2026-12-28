// A proxy for one Chrome: lets it reach the internet, but neither this Mac nor the home network,
// except for the one address that the user has named. It decides by the number behind a name and
// connects to that same number, so a name can't change its meaning in between.
import { lookup } from "node:dns/promises";
import { BlockList, connect, createServer, isIPv4, type Socket } from "node:net";

const LOCAL = new BlockList();
// Everything that isn't the public internet: iana.org/assignments/iana-ipv4-special-registry
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  LOCAL.addSubnet(net, bits, "ipv4");

/** Any IPv6 address counts as local, because devices at home can have public ones. */
export const isLocal = (address: string) => !isIPv4(address) || LOCAL.check(address, "ipv4");

const LONGEST_HEAD = 64 * 1024;
const REFUSED = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

export type Filter = { port: number; close(): void };

type Find = (host: string, family: 0 | 4) => Promise<{ address: string }[]>;
const byName: Find = (host, family) => lookup(host, { all: true, family });

/** The number behind the named host is looked up only here: its owner could change it later. */
type Named = { url: URL; address: string | undefined };

/** `url` is the address from the user; its host and port may be local. */
export async function startFilter(url: URL, find: Find = byName): Promise<Filter> {
  const found = (await find(hostOf(url), 0).catch(() => [])).map(({ address }) => address);
  const address = found.find((one) => !isLocal(one)) ?? found.find(isIPv4) ?? found[0];
  const named: Named = { url, address };
  const open = new Set<Socket>();
  const keep = (socket: Socket) => {
    open.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => open.delete(socket));
  };
  const server = createServer((client) => {
    keep(client);
    let head = Buffer.alloc(0);
    const read = (piece: Buffer) => {
      head = Buffer.concat([head, piece]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > LONGEST_HEAD) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      void pass(client, head.toString("latin1", 0, end), head.subarray(end + 4), named, find, keep);
    };
    client.on("data", read);
  });
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", ready);
  });
  return {
    port: (server.address() as { port: number }).port,
    close() {
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}

async function pass(
  client: Socket,
  head: string,
  rest: Buffer,
  named: Named,
  find: Find,
  keep: (socket: Socket) => void,
): Promise<void> {
  const [first = "", ...lines] = head.split("\r\n");
  const [method = "", target = ""] = first.split(" ");
  const tunnel = method === "CONNECT";
  const text = tunnel ? `https://${target}` : target;
  const url = URL.canParse(text) ? new URL(text) : undefined;
  const place = url && (await placeOf(url, named, find));
  if (client.destroyed) return; // Closed during the lookup.
  if (!url || !place) return void client.end(REFUSED);

  const server = connect(place);
  keep(server);
  server.on("error", () => client.destroy());
  server.on("close", () => client.end());
  client.on("close", () => server.destroy());
  server.once("connect", () => {
    if (tunnel) client.write("HTTP/1.1 200 OK\r\n\r\n");
    else {
      // One request for each connection, so none goes unseen to a place that was checked before.
      const others = lines.filter((line) => !/^(proxy-)?connection:/i.test(line));
      const start = `${method} ${url.pathname}${url.search} HTTP/1.1`;
      server.write([start, ...others, "Connection: close", "", ""].join("\r\n"), "latin1");
    }
    server.write(rest);
    client.pipe(server);
    server.pipe(client);
  });
}

const portOf = ({ port, protocol }: URL) => Number(port) || (protocol === "http:" ? 80 : 443);

const hostOf = ({ hostname }: URL) => hostname.replace(/^\[|\]$/g, "");

async function placeOf(
  url: URL,
  named: Named,
  find: Find,
): Promise<{ host: string; port: number } | undefined> {
  const port = portOf(url);
  if (url.hostname === named.url.hostname && port === portOf(named.url))
    return named.address === undefined ? undefined : { host: named.address, port };
  // An address that is written as IPv6 comes back as it is, in spite of the 4.
  const found = await find(hostOf(url), 4).catch(() => []);
  const fits = found.find(({ address }) => !isLocal(address));
  return fits && { host: fits.address, port };
}
