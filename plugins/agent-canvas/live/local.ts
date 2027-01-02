// The page and its connection without anything outside of this computer: no meeting point, no package,
// no public page. Only a browser on this computer reaches it.
import { timingSafeEqual } from "node:crypto";
import type { ServerWebSocket } from "bun";
import type { RoomEvents, RoomLink } from "./room.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};
const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "frame-ancestors 'none'",
};
const PAGE_ID = /^[\w-]{1,64}$/;
/** So long a connection may stay without the room's code. */
const JOIN_MS = 5000;
/** The page then doesn't try again. */
export const WRONG_CODE = 4001;

type Seat = { page: string; timer?: ReturnType<typeof setTimeout> };

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class LocalLink implements RoomLink {
  private readonly pages = new Map<string, ServerWebSocket<Seat>>();
  private server: ReturnType<typeof Bun.serve> | undefined;
  private code = "";

  constructor(
    private readonly options: {
      files: Record<string, string>;
      /** The last one, so that an open page finds the program again. Another one if it's taken. */
      port?: number;
      events: RoomEvents;
    },
  ) {}

  get port(): number {
    return this.server!.port!;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/`;
  }

  async listen(code: string): Promise<void> {
    this.code = code;
    try {
      this.server = this.serve(this.options.port ?? 0);
    } catch (error) {
      if (!this.options.port) throw error;
      this.server = this.serve(0);
    }
  }

  send(page: string, frame: Record<string, unknown>): boolean {
    const there = this.pages.get(page);
    there?.send(JSON.stringify(frame));
    return there !== undefined;
  }

  stop(): void {
    void this.server?.stop(true);
    this.pages.clear();
  }

  private serve(port: number) {
    const { files } = this.options;
    return Bun.serve<Seat>({
      hostname: "127.0.0.1",
      port,
      fetch: (request, self) => {
        const none = new Response("Not found", { status: 404, headers: HEADERS });
        const here = `127.0.0.1:${self.port}`;
        // A page elsewhere could lead its own name to this address, but not with this host.
        if (request.method !== "GET" || request.headers.get("host") !== here) return none;
        const name = new URL(request.url).pathname.slice(1) || "index.html";
        if (name === "room") {
          // Any page in the browser can open a connection to here. This one says where it's from.
          if (request.headers.get("origin") !== `http://${here}`) return none;
          return self.upgrade(request, { data: { page: "" } }) ? undefined : none;
        }
        if (!Object.hasOwn(files, name)) return none;
        const type = TYPES[name.split(".").pop()!]!;
        return new Response(files[name], { headers: { ...HEADERS, "content-type": type } });
      },
      websocket: {
        // From the page come only the code and that it's there.
        maxPayloadLength: 4096,
        open: (socket) => {
          socket.data.timer = setTimeout(() => socket.close(), JOIN_MS);
        },
        message: (socket, text) => this.heard(socket, String(text)),
        close: (socket) => {
          clearTimeout(socket.data.timer);
          const { page } = socket.data;
          if (this.pages.get(page) !== socket) return;
          this.pages.delete(page);
          this.options.events.gone(page);
        },
      },
    });
  }

  private heard(socket: ServerWebSocket<Seat>, text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = { ...(JSON.parse(text) as object) };
    } catch {
      return socket.close();
    }
    const { page } = socket.data;
    if (page) return this.options.events.frame(page, frame);
    const { type, code, page: id } = frame;
    if (type !== "local.join" || typeof id !== "string" || !PAGE_ID.test(id)) return socket.close();
    if (typeof code !== "string" || !same(code, this.code))
      return socket.close(WRONG_CODE, "wrong code");
    clearTimeout(socket.data.timer);
    socket.data.page = id;
    const before = this.pages.get(id);
    this.pages.set(id, socket);
    before?.close();
    socket.send(JSON.stringify({ v: 1, type: "local.joined" }));
    this.options.events.open(id);
  }
}
