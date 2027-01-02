// A page as far as the link and the signature go, in the same process, for the tests.
import { afterEach } from "bun:test";
import { createLink, type Link } from "../agent-comms/link/browser/index";
import { WatchedConnection } from "../agent-comms/link/test/trail";
import { type Body, fromHash, open, publicKey } from "../live/signed.ts";

Object.assign(globalThis, { RTCPeerConnection: WatchedConnection });
export const NONCE = "0".repeat(32);
const links: Link[] = [];
afterEach(async () => {
  for (const link of links.splice(0)) await link.close();
});

export async function visit(hash: string, broker: string, id: string) {
  const { code, key } = fromHash(hash)!;
  const link: Link = createLink({ page: id, brokers: [broker], stun: [] });
  links.push(link);
  const [checked, got]: [CryptoKey, Body[]] = [await publicKey(key), []];
  let turn = Promise.resolve();
  link.on("state", (state) => {
    if (state === "connected") link.send({ v: 1, type: "live.hello", nonce: NONCE });
  });
  link.on("frame", (frame) => {
    turn = turn.then(async () => {
      const body = await open(checked, NONCE, got.at(-1)?.n ?? 0, frame);
      if (body) got.push(body);
    });
  });
  await link.connect(code);
  return { link, got };
}
