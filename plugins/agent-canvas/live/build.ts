#!/usr/bin/env bun
// Builds the public page into a folder: bun plugins/agent-canvas/live/build.ts <folder>
// It holds no content, no name and no code; all of that comes over the connection.
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { linkFrom, linkWithPackages } from "./packages.ts";
import { licensesOf } from "../agent-comms/page/licenses.ts";

const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** `local`: the page that the program serves itself, on this computer only. The other one is public and
 *  has the link of Agent Comms with its packages. */
export async function build(local = false, fetchPackages = false): Promise<Record<string, string>> {
  const options = {
    entrypoints: [join(import.meta.dir, local ? "local-main.ts" : "main.ts")],
    target: "browser" as const,
    format: "esm" as const,
    minify: true,
    metafile: true,
    plugins: local ? [] : [linkFrom(await linkWithPackages(fetchPackages))],
  };
  const result = await Bun.build(options);
  // By itself, because types for an older Bun don't know `metafile` yet.
  const { metafile } = result as { metafile?: { inputs: object } };
  const text = (name: string) => Bun.file(join(import.meta.dir, name)).text();
  const styles = await Promise.all(["style.css", "names.css", "view.css"].map(text));
  const css = styles.join("").replace(/\/\*[\s\S]*?\*\/\n*/g, "");
  const js = await result.outputs[0]!.text();
  // A browser keeps files of a public page for a while. A new address gets it the new one at once. Both
  // have the same mark, so that a page can tell whether they belong together, see `newer.ts`.
  const mark = (of: string) => hash(of).slice(0, 12);
  const version = mark(js + css);
  const frame = (await text("index.html"))
    // Not every browser counts a connection to its own page as 'self'.
    .replace("connect-src 'self' wss:", local ? "connect-src 'self' ws://127.0.0.1:*" : "$&");
  const html = frame
    .replace("<html ", `<html data-frame="${mark(frame)}" `)
    .replace('"style.css"', `"style.css?v=${version}"`)
    .replace('"app.js"', `"app.js?v=${version}"`);
  return {
    "index.html": html,
    "style.css": css,
    "app.js": js,
    "licenses.txt": await licensesOf(Object.keys(metafile!.inputs)),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const fetchPackages = args.at(-1) === "--fetch-packages" && args.pop() !== undefined;
  const [out, ...more] = args;
  if (!out || more.length > 0 || out.startsWith("-")) {
    console.error("Usage: bun plugins/agent-canvas/live/build.ts <folder> [--fetch-packages]");
    process.exit(2);
  }
  await mkdir(out, { recursive: true });
  for (const [name, text] of Object.entries(await build(false, fetchPackages))) {
    await Bun.write(join(out, name), text);
    console.log(`${hash(text)}  ${name}`);
  }
  console.log(`Built into ${resolve(out)}`);
}
