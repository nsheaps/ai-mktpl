// Everything the page shows is signed by the program. Whoever only has the code can join the room, but
// can't show anything there: the key to check with is in the link, the one to sign with stays on the Mac.
import type { Names } from "./canvases.ts";
import type { Call, Other } from "./pages.ts";
import type { Review } from "./review.ts";

/** From the page, once for each connection. The number is new each time, so nothing old counts again. */
export type Hello = { v: 1; type: "live.hello"; nonce: string };
/** From the page: what the body with this number shows can only be seen by scrolling there, or all of it
 *  fits again after that. */
export type Long = {
  v: 1;
  type: "live.long" | "live.fits";
  n: number;
  width: number;
  height: number;
};
/** From the page: somebody has opened this number there, or gone back from it to the list.
 *  `again`: it was open already, and only the connection is new. */
export type Turned = {
  v: 1;
  type: "live.opened" | "live.closed";
  number: string;
  again?: boolean;
};
/** From the page: an older canvas, for this page alone. */
export type Want = { v: 1; type: "live.want"; id: string };
export type Signed = { v: 1; type: "live.signed"; body: string; sig: string };
export type Body =
  | { n: number; type: "picture"; file: string; data: string }
  /** All that can be chosen beside what is shown, and what was asked for last. Comes before it, and only
   *  when it has changed. */
  | { n: number; type: "pages"; pages: Other[]; call?: Call }
  /** `late`: the last known state, nothing newer can be had at the moment. */
  | { n: number; type: "show"; review: Review; late: boolean; needs?: number }
  /** All canvases that one can go back to. */
  | ({ n: number; type: "names" } & Names)
  /** The older one that this page has asked for; without `review` it can't be had. */
  | { n: number; type: "kept"; id: string; review?: Review }
  /** Nobody is showing anything. `now`: it was ended for good, so the page is emptied at once. Without
   *  it, the program may be back in a moment, and the page keeps what it has for a while. */
  | { n: number; type: "nothing"; now?: boolean };

/** One more whenever an older page can't show something new. The page then asks to be loaded anew. */
export const LEVEL = 1;

const NONCE = /^[0-9a-f]{32}$/;
export const isNonce = (value: unknown): value is string =>
  typeof value === "string" && NONCE.test(value);

const bytesOf = (nonce: string, body: string) =>
  new TextEncoder().encode(`agent-canvas/live/1\n${nonce}\n${body}`);

export const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
};
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (one) => one.charCodeAt(0));

export async function sign(key: CryptoKey, nonce: string, body: Body): Promise<Signed> {
  const text = JSON.stringify(body);
  const sig = await crypto.subtle.sign("Ed25519", key, bytesOf(nonce, text));
  return { v: 1, type: "live.signed", body: text, sig: toBase64(new Uint8Array(sig)) };
}

/** `after`: the last number that was taken. Undefined for anything that isn't the program's, or old. */
export async function open(
  key: CryptoKey,
  nonce: string,
  after: number,
  message: Record<string, unknown>,
): Promise<Body | undefined> {
  const { body, sig } = message;
  if (typeof body !== "string" || typeof sig !== "string") return undefined;
  try {
    const right = await crypto.subtle.verify("Ed25519", key, fromBase64(sig), bytesOf(nonce, body));
    if (!right) return undefined;
    const said = JSON.parse(body) as Body;
    return said.n > after ? said : undefined;
  } catch {
    return undefined;
  }
}

/** What stands behind the `#`: the code of the room and the program's public key. */
const LINK = /^([0-9a-f]{32})\.([\w-]{43})$/;
export const toHash = (code: string, key: string) => `${code}.${key}`;
export function fromHash(hash: string): { code: string; key: string } | undefined {
  const [, code, key] = LINK.exec(hash.replace(/^#/, "")) ?? [];
  return code && key ? { code, key } : undefined;
}

export const publicKey = (key: string) =>
  crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: key }, "Ed25519", false, [
    "verify",
  ]);
