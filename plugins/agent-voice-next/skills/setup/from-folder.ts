// For setup.sh --from: gives Bun the .tgz files of a folder, as a registry on this Mac only would. Bun
// compares each with the checksum in the lock file, so it doesn't matter where the files come from.
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";

const folder = process.argv[2]!;
const files = new Set(readdirSync(folder));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    // /@scope/name/-/name-1.0.0.tgz. "npm pack" calls the same file scope-name-1.0.0.tgz.
    const path = decodeURIComponent(new URL(request.url).pathname);
    const scope = /^\/@([^/]+)\//.exec(path)?.[1];
    const names = scope ? [`${scope}-${basename(path)}`, basename(path)] : [basename(path)];
    const name = names.find((one) => files.has(one));
    if (name) return new Response(Bun.file(join(folder, name)));
    console.error(`Not in the folder: ${names[0]}`);
    return new Response("Not found", { status: 404 });
  },
});
console.log(server.port);
