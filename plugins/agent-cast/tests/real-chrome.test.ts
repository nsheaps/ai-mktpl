// The only tests that start the real Chrome. Its casting is off, and it has no window.
// They run only when asked for: the pages come from this Mac, but Chrome itself may use the
// network, and that it doesn't look for Cast devices hangs on one option.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { findChrome } from "../src/chrome.ts";
import { pictureFrom } from "../src/picture.ts";

const never = new AbortController().signal;
const ASKED = process.env.AGENT_CAST_REAL_CHROME === "1";
/** Apart, because WebRTC would announce this Mac in the home network if its option failed. So this
 *  one runs through quiet-chrome.sh, which switches just that announcing off. */
const ASKED_WEBRTC = process.env.AGENT_CAST_REAL_CHROME === "webrtc";
/** The same without our option for WebRTC, to see that the test can fail at all. */
const ASKED_WITHOUT = process.env.AGENT_CAST_REAL_CHROME === "webrtc-without";

test.skipIf(!ASKED)("a page becomes a picture of 1280 by 720", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/page"
        ? new Response("<body style='background:#0a0'>Hello", {
            headers: { "content-type": "text/html" },
          })
        : new Response("no", { status: 404 }),
  });
  try {
    const { bytes, type } = await pictureFrom(`${server.url}page`, never);
    expect(type).toBe("image/png");
    const header = Buffer.from(bytes);
    expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([1280, 720]);
    await expect(pictureFrom(`${server.url}missing`, never)).rejects.toThrow(
      "answers with error 404",
    );
  } finally {
    await server.stop(true);
  }
});

test.skipIf(!ASKED)("a page reaches nothing else on this Mac", async () => {
  const reached: string[] = [];
  const other = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      reached.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response("no");
    },
  });
  const udp = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: { data: () => void reached.push("udp") },
  });
  const script = `
    const there = "127.0.0.1:${other.port}";
    document.body.append(Object.assign(document.createElement("iframe"), { src: "http://" + there + "/frame" }));
    document.body.append(Object.assign(document.createElement("img"), { src: "http://localhost:${other.port}/picture" }));
    fetch("http://" + there + "/post", { method: "POST", mode: "no-cors", body: "x" }).catch(() => {});
    new WebSocket("ws://" + there + "/socket");
    new WebTransport("https://127.0.0.1:${udp.port}/").ready.catch(() => {});
    fetch("/ran");
  `;
  let ran = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      ran ||= new URL(request.url).pathname === "/ran";
      const headers = { "content-type": "text/html" };
      return new Response(`<body>Hello<script>${script}</script>`, { headers });
    },
  });
  try {
    await pictureFrom(server.url.href, never);
    expect(ran).toBe(true);
    expect(reached).toEqual([]);
  } finally {
    udp.close();
    await Promise.all([server.stop(true), other.stop(true)]);
  }
});

/** What a page with WebRTC reaches on this Mac, and what it asks its own server for. */
async function callFromPage(without = ""): Promise<{ asked: string[]; reached: string[] }> {
  // Two servers for it, both on this Mac. Chrome may try a way without naming it to the page, so
  // what counts is that nothing arrives, not even a connection.
  const reached: string[] = [];
  const udp = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: { data: () => void reached.push("udp") },
  });
  const tcp = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { open: () => void reached.push("tcp"), data() {} },
  });
  const script = `
    const call = new RTCPeerConnection({ iceServers: [
      { urls: "stun:127.0.0.1:${udp.port}" },
      { urls: "turn:127.0.0.1:${tcp.port}?transport=tcp", username: "x", credential: "x" },
    ] });
    call.onicecandidate = ({ candidate }) => candidate?.candidate && fetch("/way");
    call.onicegatheringstatechange = () => call.iceGatheringState === "complete" && fetch("/done");
    call.createDataChannel("x");
    call.createOffer().then((offer) => call.setLocalDescription(offer));
  `;
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      asked.push(new URL(request.url).pathname);
      const headers = { "content-type": "text/html" };
      return new Response(`<body>Hello<script>${script}</script>`, { headers });
    },
  });
  const before = process.env.CHROME_PATH;
  process.env.REAL_CHROME = findChrome();
  process.env.CHROME_PATH = join(import.meta.dir, "quiet-chrome.sh");
  process.env.CHROME_WITHOUT = without;
  try {
    await pictureFrom(server.url.href, never);
    return { asked, reached };
  } finally {
    if (before === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = before;
    udp.close();
    tcp.stop(true);
    await server.stop(true);
  }
}

test.skipIf(!ASKED_WEBRTC)("a page gets no way around the filter with WebRTC", async () => {
  const { asked, reached } = await callFromPage();
  expect(asked).toContain("/done");
  expect(asked).not.toContain("/way");
  expect(reached).toEqual([]);
});

test.skipIf(!ASKED_WITHOUT)("without our option, the same page does get out", async () => {
  const { asked, reached } = await callFromPage("--webrtc-ip-handling-policy");
  console.log(`Without the option: ${[...new Set([...asked, ...reached])].join(" ")}`);
  expect(asked.includes("/way") || reached.length > 0).toBe(true);
});

test.skipIf(!ASKED)(
  "a page that leads to a code isn't pictured, by redirect or by script",
  async () => {
    const asked: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        asked.push(pathname);
        if (pathname === "/redirect") return Response.redirect("/landed?code=EXAMPLE");
        const jump = pathname === "/jump" ? "location.href = '/landed?token=EXAMPLE'" : "";
        const quiet = pathname === "/quiet" ? "history.pushState(0, '', '#EXAMPLE')" : "";
        const headers = { "content-type": "text/html" };
        return new Response(`<body>Hello<script>${jump}${quiet}</script>`, { headers });
      },
    });
    try {
      for (const path of ["redirect", "jump", "quiet"])
        await expect(pictureFrom(`${server.url}${path}`, never)).rejects.toThrow("isn't shown");
      expect(asked).not.toContain("/landed");
    } finally {
      await server.stop(true);
    }
  },
);
