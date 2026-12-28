#!/usr/bin/env bun
// Builds the page into a folder of static files that work under any path.
// Usage: bun page/build.ts <folder> [--preview] [--moved-to <path>]
//
// --preview is for a second address beside the page in use: names of its own for what it keeps,
// nothing taken over from the page before, and "Preview" at the top.
//
// --moved-to is for the old address after the page has moved to another one of the same site, such as
// /new/page/. Only version.json differs then.
//
// The version comes from the manifest of the plugin and goes into the page, version.json and the
// addresses of the files, so they can't differ. licenses.txt names the packages in the bundle.

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { licensesOf } from "./licenses.ts";

const HERE = import.meta.dir;

export type BuildOptions = {
  out: string;
  version?: string;
  entry?: string;
  preview?: boolean;
  movedTo?: string;
  /** The folder whose `node_modules` has the packages, if they aren't beside the source. */
  packages?: string;
};

export async function build({
  out,
  version,
  entry,
  preview = false,
  movedTo,
  packages,
}: BuildOptions): Promise<string> {
  version ??= await manifestVersion();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a version: ${version}`);
  // Only a path of the same site: the call's code goes along and must not get elsewhere.
  if (movedTo !== undefined && !/^(\/[\w-]+)+\/$/.test(movedTo))
    throw new Error(`Not a path: ${movedTo}`);
  const source = join(HERE, "src");
  const page = await bundle(entry ?? join(source, "main.ts"), version, preview, packages);
  const worklet = await bundle(join(source, "worklet.ts"), version, preview, packages);
  // Before anything is written: a build that fails leaves no page without its licences.
  const licenses = await licensesOf([...page.files, ...worklet.files]);
  await mkdir(out, { recursive: true });
  await Bun.write(join(out, "app.js"), page.code);
  await Bun.write(join(out, "worklet.js"), worklet.code);
  await Bun.write(join(out, "licenses.txt"), licenses);
  const label = preview ? "<strong>Preview</strong>" : "";
  const html = await Bun.file(join(source, "index.html")).text();
  await Bun.write(
    join(out, "index.html"),
    html.replaceAll("__VERSION__", version).replace("__LABEL__", label),
  );
  const style = await Bun.file(join(source, "style.css")).text();
  await Bun.write(join(out, "style.css"), style.replace(/\/\*[\s\S]*?\*\/\n*/g, ""));
  await Bun.write(join(out, "version.json"), JSON.stringify({ version, movedTo }));
  return version;
}

async function manifestVersion(): Promise<string> {
  const manifest = Bun.file(join(HERE, "../.claude-plugin/plugin.json"));
  return (await manifest.json()).version;
}

/** `files` went into it. */
async function bundle(
  entry: string,
  version: string,
  preview: boolean,
  packages?: string,
): Promise<{ code: Blob; files: string[] }> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    metafile: true,
    plugins: packages
      ? [
          {
            name: "packages from another folder",
            setup: (build) =>
              void build.onResolve({ filter: /^@noble\// }, ({ path }) => ({
                path: Bun.resolveSync(path, packages),
              })),
          },
        ]
      : [],
    define: { __VERSION__: JSON.stringify(version), __PREVIEW__: String(preview) },
  });
  return { code: result.outputs[0]!, files: Object.keys(result.metafile!.inputs) };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { preview: { type: "boolean" }, "moved-to": { type: "string" } },
    allowPositionals: true,
  });
  const { preview = false, "moved-to": movedTo } = values;
  const [out, ...more] = positionals;
  if (!out || more.length) {
    console.error("Usage: bun page/build.ts <folder> [--preview] [--moved-to <path>]");
    process.exit(2);
  }
  const version = await build({ out: resolve(out), preview, movedTo });
  for (const file of [...new Bun.Glob("**").scanSync(resolve(out))].sort()) {
    const bytes = await Bun.file(join(resolve(out), file)).arrayBuffer();
    console.log(`${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}  ${file}`);
  }
  console.log(`Built ${preview ? "the preview of " : ""}version ${version} into ${resolve(out)}`);
}
