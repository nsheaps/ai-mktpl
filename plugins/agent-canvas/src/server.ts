// The page and its room's code, for this Mac only.
import { timingSafeEqual } from "node:crypto";
import type { Room } from "./messages.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};
const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' wss: ws://127.0.0.1:*; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function serve(options: {
  /** Empty while the program is still starting. */
  files: () => Record<string, string>;
  room: () => Room | undefined;
  /** How far the page has come, before it has a connection. */
  stage: (message: unknown) => void;
  /** Whoever knows it may end the program. */
  key: string;
  /** Ends everything; the answer waits for it and says how it went. `how`: what was sent with it. */
  stop: (how: string) => Promise<string>;
  /** What a running program can be told besides. */
  tell?: (text: string) => string | Promise<string>;
}): { port: number; url: string; close: () => void } {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Ending it all may take a while.
    idleTimeout: 120,
    async fetch(request, self): Promise<Response> {
      const none = new Response("Not found", { status: 404, headers: HEADERS });
      // A page elsewhere could lead its own name to this address, but not with this host.
      if (request.headers.get("host") !== `127.0.0.1:${self.port}`) return none;
      const name = new URL(request.url).pathname.slice(1) || "index.html";
      if (request.method === "POST") {
        // Another page can't send this header without asking first, and nobody answers that.
        const word = request.headers.get("x-agent-canvas") ?? "";
        const room = options.room();
        if (name === "room" && word === "1" && room)
          return Response.json(room, { headers: HEADERS });
        if (name === "stage" && word === "1") {
          options.stage(await request.json().catch(() => undefined));
          return new Response(null, { status: 204, headers: HEADERS });
        }
        if (!same(word, options.key)) return none;
        if (name === "there") return new Response(null, { status: 204, headers: HEADERS });
        if (name === "stop")
          return new Response(await options.stop(await request.text()), { headers: HEADERS });
        if (name === "tell" && options.tell)
          return new Response(await options.tell(await request.text()), { headers: HEADERS });
        return none;
      }
      const files = options.files();
      const text = Object.hasOwn(files, name) ? files[name] : undefined;
      if (text === undefined || request.method !== "GET") return none;
      const type = TYPES[name.split(".").pop()!]!;
      return new Response(text, { headers: { ...HEADERS, "content-type": type } });
    },
  });
  const port = server.port!;
  return { port, url: `http://127.0.0.1:${port}/`, close: () => void server.stop() };
}
