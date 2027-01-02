// The licence texts of the packages that are really in the bundle. Their licences ask for it.

import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const TEXTS = /^(licen[sc]e|copying|notice)/i;
const CODE = /\.([cm]?[jt]sx?|json|map)$/i;
const LINE = "=".repeat(80);

/** The folders of the packages that these files come from, each once. */
export function packagesOf(files: Iterable<string>): string[] {
  const folders = [...files].map((file) => /^.*\/node_modules\/(@[^/]+\/)?[^/]+/.exec(file)?.[0]);
  return [...new Set(folders.filter((folder) => folder !== undefined))].sort();
}

/** `more` is work of others that is in no package, such as icons. Throws if a package has no licence
 *  text: such a page must not be published. */
export async function licensesOf(
  files: Iterable<string>,
  more: { name: string; file: string }[] = [],
): Promise<string> {
  const parts = ["This page contains the following work of others, bundled and minified.\n"];
  for (const folder of packagesOf([...files].map((file) => resolve(file)))) {
    const { name, version, homepage } = await Bun.file(join(folder, "package.json")).json();
    const names = (await readdir(folder)).filter((file) => TEXTS.test(file) && !CODE.test(file));
    const files = names.sort().map((file) => Bun.file(join(folder, file)).text());
    const texts = (await Promise.all(files)).filter((text) => text.trim());
    if (texts.length === 0) throw new Error(`${name} ${version} has no licence text.`);
    parts.push([LINE, `${name} ${version}`, homepage, LINE].filter(Boolean).join("\n") + "\n");
    for (const text of texts) parts.push(text + "\n");
  }
  for (const { name, file } of more)
    parts.push(`${LINE}\n${name}\n${LINE}\n`, (await Bun.file(file).text()) + "\n");
  return parts.length > 1 ? parts.join("\n") : "This page contains no work of others.\n";
}
