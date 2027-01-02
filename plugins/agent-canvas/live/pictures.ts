// The page gets pictures only as bytes. This is where they come from: out of the data itself, or from
// an address that begins as the command has named it. Nothing else is ever asked for.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean, hasOwnColours } from "./clean.ts";
import { MAX_PICTURE, pictureType } from "./review.ts";

/** What fits into one message of the link: as base64 it grows by a third, and the rest needs room too. */
const FITS = 700 * 1024;
const SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc";

/** With the Mac's own tool. The page never gets anything but pixels, also from an SVG. */
async function convert(bytes: Uint8Array, ending: string, ...how: string[]): Promise<Uint8Array> {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-picture-"));
  try {
    const [from, to] = [join(folder, `from${ending}`), join(folder, "to")];
    await writeFile(from, bytes);
    const child = Bun.spawn(["/usr/bin/sips", ...how, from, "--out", to], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      timeout: 10_000,
    });
    if ((await child.exited) !== 0) throw new Error("a picture couldn't be converted");
    return await Bun.file(to).bytes();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Colours as every screen has them, without a profile of its own. */
async function withPlainColours(bytes: Uint8Array): Promise<Uint8Array> {
  const type = pictureType(bytes);
  if ((type !== "image/jpeg" && type !== "image/png") || !hasOwnColours(bytes)) return bytes;
  return convert(bytes, "", "-m", SRGB);
}

/** Of a JPEG: the longer of its two sides. */
function longSide(bytes: Uint8Array): number {
  const all = Buffer.from(bytes);
  for (let at = 2; at + 9 < all.length; at += 2 + all.readUInt16BE(at + 2)) {
    const kind = all[at + 1]!;
    if (kind >= 0xc0 && kind <= 0xc2)
      return Math.max(all.readUInt16BE(at + 5), all.readUInt16BE(at + 7));
  }
  return Infinity;
}

/** Large ones become JPEG, and smaller step by step until they fit. */
async function toFit(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length <= FITS) return bytes;
  // The first time only as JPEG. A side longer than its own would make it larger.
  let own = Infinity;
  for (const side of [0, 2560, 1920, 1280, 960, 640]) {
    if (side >= own) continue;
    const size = side ? ["-Z", String(side)] : [];
    const how = ["-s", "format", "jpeg", "-s", "formatOptions", "80", ...size];
    const smaller = await convert(bytes, "", ...how);
    if (smaller.length <= FITS) return smaller;
    if (!side) own = longSide(smaller);
  }
  throw new Error("a picture is too large");
}

async function fromData(src: string): Promise<Uint8Array> {
  const [, kind = "", text = ""] = /^data:([^,]*),(.*)$/s.exec(src) ?? [];
  if (text.length > MAX_PICTURE * 3) throw new Error("a picture is too large");
  const bytes = kind.endsWith(";base64")
    ? Buffer.from(text, "base64")
    : Buffer.from(decodeURIComponent(text));
  return kind.startsWith("image/svg+xml")
    ? // Only by its ending does the tool know what it is.
      convert(bytes, ".svg", "-s", "format", "png")
    : bytes;
}

async function fromWeb(src: string, allowed: string | undefined): Promise<Uint8Array> {
  const url = URL.canParse(src) ? new URL(src).href : "";
  if (!allowed || !url.startsWith(allowed))
    throw new Error("a picture's address isn't under --pictures-from");
  // Not to be led elsewhere, for example to something in the home network.
  const options = { redirect: "error", signal: AbortSignal.timeout(15_000) } as const;
  const answer = await fetch(url, options).catch(() => {
    // Bun's own words name the address.
    throw new Error("a picture's address doesn't answer, or leads elsewhere");
  });
  if (!answer.ok || !answer.body) throw new Error(`a picture's address answers ${answer.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of answer.body) {
    size += part.length;
    if (size > MAX_PICTURE) throw new Error("a picture is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export class Pictures {
  /** By where it came from. Those that failed are asked for again only after a minute. */
  private readonly known = new Map<string, { file: string; until: number }>();
  /** By the hash of the bytes, as base64. */
  readonly files = new Map<string, string>();

  constructor(
    private readonly allowed: string | undefined,
    private readonly say: (text: string) => void,
  ) {}

  /** The name under which the page gets it, or nothing if it can't be had. */
  async take(src: string): Promise<string> {
    const known = this.known.get(src);
    if (known && Date.now() < known.until) return known.file;
    let file = "";
    try {
      const whole = await (src.startsWith("data:") ? fromData(src) : fromWeb(src, this.allowed));
      if (whole.length > MAX_PICTURE) throw new Error("a picture is too large");
      if (!pictureType(whole)) throw new Error("a picture is none of PNG, JPEG, GIF, WebP and SVG");
      // Last of all, because the Mac's tool keeps the details, too.
      const bytes = clean(await toFit(await withPlainColours(whole)));
      file = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      this.files.set(file, Buffer.from(bytes).toString("base64"));
    } catch (error) {
      this.say(`problem: ${error instanceof Error ? error.message : "a picture is missing"}`);
    }
    this.known.set(src, { file, until: file ? Infinity : Date.now() + 60_000 });
    return file;
  }

  /** Those that nothing shows any more. */
  forget(used: Set<string>): void {
    for (const file of this.files.keys()) if (!used.has(file)) this.files.delete(file);
    for (const [src, { file }] of this.known) if (file && !used.has(file)) this.known.delete(src);
  }
}
