// What both halves did, step by step, for a test that waits in vain: "not connected" alone doesn't
// say whether the meeting point, the offer, the answer or the connection itself was missing.
import ndc from "node-datachannel";
import { RTCPeerConnection } from "node-datachannel/polyfill";

const MOST = 400;
let steps: [at: number, what: string][] = [];

export function step(what: string): void {
  steps.push([Date.now(), what]);
  if (steps.length > MOST) steps.splice(0, MOST / 2);
}

/** The steps since the test began, with milliseconds before now. No descriptions and no codes. */
export function trail(): string {
  const now = Date.now();
  const lines = steps.map(([at, what]) => `${String(at - now).padStart(7)} ms  ${what}`);
  return ["What happened before:", ...lines].join("\n");
}

export const newTrail = () => void (steps = []);

const EVENTS = ["connectionstatechange", "iceconnectionstatechange", "icegatheringstatechange"];
let count = 0;

/** The page's half in these tests, with its states in the trail. */
export class WatchedConnection extends RTCPeerConnection {
  constructor(config?: ConstructorParameters<typeof RTCPeerConnection>[0]) {
    super(config);
    const name = `page's connection ${++count}`;
    step(`${name}: made`);
    const say = () =>
      step(
        `${name}: ${this.connectionState}, ice ${this.iceConnectionState}, ` +
          `addresses ${this.iceGatheringState}`,
      );
    for (const event of EVENTS) this.addEventListener(event, say);
  }
}

/** The same for the Mac's half, and what the library itself reports. */
export function watchMac(): void {
  const Real = ndc.PeerConnection;
  ndc.PeerConnection = new Proxy(Real, {
    construct(_target, values) {
      const peer = new Real(...(values as ConstructorParameters<typeof Real>));
      const name = `Mac's connection ${++count}`;
      step(`${name}: made`);
      const onStateChange = peer.onStateChange.bind(peer);
      // The library's methods can't be assigned, only covered.
      Object.defineProperty(peer, "onStateChange", {
        value: (handler: (state: string) => void) =>
          onStateChange((state) => {
            step(`${name}: ${state}`);
            handler(state);
          }),
      });
      peer.onIceStateChange((state) => step(`${name}: ice ${state}`));
      peer.onGatheringStateChange((state) => step(`${name}: addresses ${state}`));
      return peer;
    },
  });
  // Lines with addresses or passwords stay out.
  const secret =
    /a=|ice-|pwd|password|v=0|candidate|\d+\.\d+\.\d+\.\d+|([\da-f]{0,4}:){3}|::[\da-f]{0,4}(?![\w~])|Wrapper::|poll/i;
  const level = (process.env.LINK_TRAIL_LEVEL ?? "Warning") as Parameters<typeof ndc.initLogger>[0];
  ndc.initLogger(level, (_level, message) => {
    if (!secret.test(message)) step(`  library: ${message.replaceAll("\n", " ").slice(0, 180)}`);
  });
}
