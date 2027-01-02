#!/usr/bin/env bun
// Builds the page. The program serves it from memory; for publishing it goes into a folder:
// bun plugins/agent-canvas/page/build.ts <folder>
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { licensesOf } from "../agent-comms/page/licenses.ts";
import { linkFrom, linkWithPackages } from "../live/packages.ts";

/** `link`: the folder of Agent Comms' link with its packages. */
export async function build(link: string): Promise<Record<string, string>> {
  // By itself, because types for an older Bun don't know `metafile` yet.
  const options = {
    entrypoints: [join(import.meta.dir, "main.ts")],
    target: "browser" as const,
    format: "esm" as const,
    minify: true,
    metafile: true,
    plugins: [linkFrom(link)],
  };
  const result = await Bun.build(options);
  const { metafile } = result as { metafile?: { inputs: object } };
  const text = (name: string) => Bun.file(join(import.meta.dir, name)).text();
  return {
    "index.html": await text("index.html"),
    // Comments are for whoever works on it, not for a public page.
    "style.css": (await text("style.css")).replace(/\/\*[\s\S]*?\*\/\n*/g, ""),
    "app.js": await result.outputs[0]!.text(),
    "licenses.txt": await licensesOf(Object.keys(metafile!.inputs)),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const fetchPackages = args.at(-1) === "--fetch-packages" && args.pop() !== undefined;
  const [out, ...more] = args;
  if (!out || more.length > 0 || out.startsWith("-")) {
    console.error("Usage: bun plugins/agent-canvas/page/build.ts <folder> [--fetch-packages]");
    process.exit(2);
  }
  await mkdir(out, { recursive: true });
  for (const [name, text] of Object.entries(await build(await linkWithPackages(fetchPackages)))) {
    await Bun.write(join(out, name), text);
    console.log(`${new Bun.CryptoHasher("sha256").update(text).digest("hex")}  ${name}`);
  }
  console.log(`Built into ${resolve(out)}`);
}
