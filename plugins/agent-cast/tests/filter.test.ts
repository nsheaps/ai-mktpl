import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "node:net";
import { type Filter, isLocal, startFilter } from "../src/filter.ts";

let server: ReturnType<typeof Bun.serve>;
let other: ReturnType<typeof Bun.serve>;
let asked: string[];
let filter: Filter;

beforeEach(async () => {
  asked = [];
  const answer = (name: string) => (request: Request) => {
    asked.push(`${name} ${new URL(request.url).pathname}`);
    return new Response("Hello");
  };
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer("named") });
  other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer("other") });
  filter = await startFilter(new URL(server.url));
});

afterEach(async () => {
  filter.close();
  await Promise.all([server.stop(true), other.stop(true)]);
});

/** Everything the filter answers to these bytes. */
function say(text: string, to = filter): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  let said = "";
  const socket = connect(to.port, "127.0.0.1", () => socket.write(text));
  socket.on("data", (piece) => (said += piece));
  socket.on("error", () => {});
  socket.on("close", () => resolve(said));
  return promise;
}
const get = (url: string, from = filter) =>
  say(`GET ${url} HTTP/1.1\r\nHost: x\r\nProxy-Connection: keep-alive\r\n\r\n`, from);

test("the named address is reached, also through a tunnel", async () => {
  expect(await get(`${server.url}page`)).toEndWith("Hello");
  const inside = "GET /tunnel HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n";
  const said = await say(`CONNECT 127.0.0.1:${server.port} HTTP/1.1\r\n\r\n${inside}`);
  expect(said).toStartWith("HTTP/1.1 200 OK");
  expect(said).toEndWith("Hello");
  expect(asked).toEqual(["named /page", "named /tunnel"]);
});

test("nothing else on this Mac is, by any name for it", async () => {
  const { port } = other;
  for (const host of [
    "127.0.0.1",
    "localhost",
    "127.1",
    "2130706433",
    "0.0.0.0",
    "[::1]",
    "[::ffff:127.0.0.1]",
  ]) {
    expect(await get(`http://${host}:${port}/`)).toStartWith("HTTP/1.1 403");
    expect(await say(`CONNECT ${host}:${port} HTTP/1.1\r\n\r\n`)).toStartWith("HTTP/1.1 403");
  }
  // The named port under another name isn't what the user has named.
  expect(await get(`http://localhost:${server.port}/`)).toStartWith("HTTP/1.1 403");
  expect(await say("nonsense\r\n\r\n")).toStartWith("HTTP/1.1 403");
  expect(asked).toEqual([]);
});

test("a named host stays what it was at the start, whatever its name says later", async () => {
  const url = `http://example.com:${server.port}/page`;
  let address = "127.0.0.1";
  const looked: string[] = [];
  const moving = await startFilter(new URL(url), async (host) => {
    looked.push(host);
    return [{ address }];
  });
  address = "::1"; // Where nobody listens: whoever followed the name would get no answer.
  expect(await get(url, moving)).toEndWith("Hello");
  moving.close();
  expect(looked).toEqual(["example.com"]);
  expect(asked).toEqual(["named /page"]);
});

test("the home network is local, the internet isn't", () => {
  for (const address of [
    "10.1.2.3",
    "172.16.0.1",
    "172.31.9.9",
    "192.168.1.1",
    "169.254.1.1",
    "100.64.0.1",
    "224.0.0.251",
    "255.255.255.255",
    "::1",
    "::ffff:127.0.0.1",
    "2606:4700:4700::1111",
  ])
    expect([address, isLocal(address)]).toEqual([address, true]);
  for (const address of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "223.1.1.1"])
    expect([address, isLocal(address)]).toEqual([address, false]);
});
