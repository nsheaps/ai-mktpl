// Serves a built page from this Mac, to this Mac only. For looking at a build before it is
// published: the files are the same ones, unchanged.
//
// Usage: bun page/serve.ts <folder> [port]

import { join, resolve } from "node:path";

const [folder, port = "8850"] = process.argv.slice(2);
if (!folder || !(await Bun.file(join(folder, "index.html")).exists())) {
  console.error("Usage: bun page/serve.ts <folder of a built page> [port]");
  process.exit(2);
}

// Only what is in the folder now, by its exact name.
const files = new Set(new Bun.Glob("**").scanSync(folder));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(port),
  fetch(request) {
    const name = new URL(request.url).pathname.slice(1) || "index.html";
    if (!files.has(name)) return new Response("Not found", { status: 404 });
    return new Response(Bun.file(join(folder, name)), { headers: { "cache-control": "no-store" } });
  },
});
console.log(`${resolve(folder)} is at http://127.0.0.1:${server.port}/ until you press Ctrl+C.`);
