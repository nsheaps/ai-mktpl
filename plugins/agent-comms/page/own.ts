// The page from the user's own computer: builds it once from this source and serves it at
// http://localhost:28417/. The hub starts this beside itself and ends it; nobody else has to.
//
// Usage: bun --no-install page/own.ts <data folder> [port]
//
// - It ends when its standard input does, so it never outlives the hub, however that ends.
// - One line on its standard output says where the page is: {"port":28417}, with "taken" if it wanted another.
// - If the page is opened with a code, it asks the hub on the same way whether that is one of its open calls:
//   {"ask":1,"code":"…"}, and gets {"re":1,"own":true}. Only then the page doesn't warn about a code from a link:
//   whoever has a code of their own can send a link to this page, too.
// - It ends with 78 if starting it again changes nothing. Its last line of errors says what to do.
// - It fetches nothing and writes only into <data folder>/page.

import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CANT_START, LINK, missing, packagesFolder, SETUP } from "../link/mac/packages.ts";
import { build } from "./build.ts";

/** Always the same: the browser keeps settings and drafts for each address, and the port is part of it.
 *  No known program uses it, and neither macOS nor Linux gives it out by itself. */
export const PORT = 28_417;
/** So many ports after it are tried if it is taken. */
const MORE_PORTS = 9;
/** The server of a hub that is just ending needs a moment to free it. */
const WAIT_MS = 5_000;
/** Without an answer of the hub in this time the code counts as a stranger's. */
const ASK_MS = 1_000;
const LONGEST_CODE = 200;
const FILES = ["app.js", "index.html", "licenses.txt", "style.css", "version.json", "worklet.js"];

const PLUGIN = resolve(import.meta.dir, "..");

/** The page looks for this name in `handover.ts`. */
const OWN_CODE = "own-code";

class CantStart extends Error {}
class PortsTaken extends Error {}
/** The hub shows the reason, and tries again after a while. */
const PORTS_TAKEN = 75;

/** Where the browser half's package is: beside the source, as in development, or in the data folder. */
export function packagesAt(data: string, link = LINK): string {
  const lacks = (place: string) =>
    missing(link, place).filter((one) => one.startsWith("@noble/hashes "));
  const place = [link, packagesFolder(data)].find((one) => lacks(one).length === 0);
  if (place) return place;
  throw new CantStart(`${SETUP} The page's package is missing: ${lacks(link).join(", ")}.`);
}

/** Changes with every file that goes into the page, so an old build is never taken for a new source. */
async function nameOfBuild(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256").update(Bun.version);
  const files = [...new Bun.Glob("{page/src,link/browser,link/common}/**/*").scanSync(PLUGIN)];
  const more = ["page/build.ts", "page/licenses.ts", "link/bun.lock"];
  for (const file of [...files, ...more].sort())
    hash.update(`\n${file}\n`).update(await Bun.file(join(PLUGIN, file)).bytes());
  const { version } = await Bun.file(join(PLUGIN, ".claude-plugin/plugin.json")).json();
  return `${version}-${hash.digest("hex").slice(0, 16)}`;
}

/** The folder with the page of this source. Builds it if it isn't there, and removes older ones. */
export async function builtPage(data: string): Promise<string> {
  const all = join(data, "page");
  const name = await nameOfBuild();
  const folder = join(all, name);
  if (FILES.every((file) => existsSync(join(folder, file)))) return folder;
  const packages = packagesAt(data);
  await mkdir(all, { recursive: true, mode: 0o700 });
  // Half a page must never be served, also if this is ended in the middle.
  const half = join(all, `half-${process.pid}`);
  await build({ out: half, packages });
  await rm(folder, { recursive: true, force: true });
  await rename(half, folder);
  for (const other of await readdir(all))
    if (other !== name && /^(half-\d+|\d+\.\d+\.\d+-[0-9a-f]{16})$/.test(other))
      await rm(join(all, other), { recursive: true, force: true });
  return folder;
}

type IsOwn = (code: string) => Promise<boolean>;
type Page = { files: Map<string, Blob>; policy: string; isOwn: IsOwn };

/** Read once: what is served stays the same, whatever happens to the folder. */
export async function read(folder: string, isOwn: IsOwn = async () => false): Promise<Page> {
  const files = new Map<string, Blob>();
  for (const name of FILES) {
    const file = Bun.file(join(folder, name));
    files.set(name, new Blob([await file.arrayBuffer()], { type: file.type }));
  }
  const html = await files.get("index.html")!.text();
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  if (!policy) throw new Error("The page has no content policy.");
  return { files, policy, isOwn };
}

export async function answer(
  request: Request,
  port: number,
  { files, policy, isOwn }: Page,
): Promise<Response> {
  const headers = {
    // As a header it can also forbid that another page shows this one inside itself.
    "content-security-policy": `${policy}; frame-ancestors 'none'`,
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
  const no = (status: number, text: string) => new Response(`${text}\n`, { status, headers });
  // Another name that leads to this computer belongs to somebody else's page.
  const host = request.headers.get("host") ?? "";
  if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(host))
    return no(421, "This page is only at localhost.");
  if (request.method !== "GET")
    return new Response("Only GET.\n", { status: 405, headers: { ...headers, allow: "GET" } });
  const { pathname, search, searchParams } = new URL(request.url);
  // One address, so that the settings are in one place, and the one that every browser trusts with a microphone.
  if (!host.startsWith("localhost:"))
    return new Response(null, {
      status: 302,
      headers: { ...headers, location: `http://localhost:${port}${pathname}${search}` },
    });
  const name = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = files.get(name);
  const code = searchParams.get("code") ?? "";
  if (file && name === "index.html" && code && code.length <= LONGEST_CODE && (await isOwn(code))) {
    const html = (await file.text()).replace("<head>", `<head><meta name="${OWN_CODE}" />`);
    return new Response(html, { headers: { ...headers, "content-type": file.type } });
  }
  return file ? new Response(file, { headers }) : no(404, "Not found.");
}

/** "localhost" is both. If only one were ours, the browser could end up at another program on the other. */
function listen(port: number, page: Page): boolean {
  const servers: Bun.Server<undefined>[] = [];
  for (const hostname of ["127.0.0.1", "::1"])
    try {
      servers.push(Bun.serve({ hostname, port, fetch: (request) => answer(request, port, page) }));
    } catch (error) {
      // Without IPv6 on this computer nobody else can be there either.
      if (hostname === "::1" && (error as { code?: string }).code !== "EADDRINUSE") continue;
      for (const server of servers) void server.stop(true);
      return false;
    }
  return true;
}

/** Waits for the wanted port first: another one is another address for the browser, without its settings. */
export async function open(page: Page, wanted = PORT, wait = WAIT_MS): Promise<number> {
  const until = Date.now() + wait;
  do {
    if (listen(wanted, page)) return wanted;
    await Bun.sleep(100);
  } while (Date.now() < until);
  for (let port = wanted + 1; port <= wanted + MORE_PORTS; port++)
    if (listen(port, page)) return port;
  throw new PortsTaken(
    `Other programs have all of its ports, ${wanted} to ${wanted + MORE_PORTS}. It tries again by itself.`,
  );
}

/** Questions to the hub, and its end: when its side of the pipe closes, this ends too. */
function askHub(): IsOwn {
  const asked = new Map<number, (own: boolean) => void>();
  let last = 0;
  void (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const part of Bun.stdin.stream()) {
      const lines = (rest + decoder.decode(part, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const { re, own } = JSON.parse(line);
        asked.get(re)?.(own === true);
      }
    }
    process.exit(0);
  })();
  return (code) =>
    new Promise((resolve) => {
      const ask = ++last;
      const done = (own: boolean) => {
        clearTimeout(late);
        asked.delete(ask);
        resolve(own);
      };
      const late = setTimeout(() => done(false), ASK_MS);
      asked.set(ask, done);
      console.log(JSON.stringify({ ask, code }));
    });
}

export const portOf = (given?: string) => (given === undefined ? PORT : Number(given));

if (import.meta.main) {
  const [data, given] = process.argv.slice(2);
  const wanted = portOf(given);
  if (!data || !Number.isInteger(wanted) || wanted < 1024 || wanted > 65_535 - MORE_PORTS) {
    console.error("Usage: bun --no-install page/own.ts <data folder> [port]");
    process.exit(2);
  }
  process.on("SIGHUP", () => {}); // The terminal of the session that started the hub may close.
  const isOwn = askHub();
  try {
    const port = await open(await read(await builtPage(resolve(data)), isOwn), wanted);
    console.log(JSON.stringify({ port, ...(port === wanted ? {} : { taken: wanted }) }));
  } catch (error) {
    // Without a path: it has the name of the account in it.
    console.error((error as Error).message.replaceAll(/\/[^\s:,]*\//g, ""));
    process.exit(
      error instanceof CantStart ? CANT_START : error instanceof PortsTaken ? PORTS_TAKEN : 1,
    );
  }
}
