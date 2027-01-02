// Takes out of a picture what isn't the picture: place, time, device, remarks, previews, and whatever
// hangs on behind its end. Only parts that are known to be needed are kept, so something new or unknown
// goes too. Of the details about a photo only the way it's turned stays.
import { pictureType } from "./review.ts";

class Unreadable extends Error {
  constructor() {
    super("a picture's parts can't be read, so it isn't sent");
  }
}

const name = (bytes: Buffer, at: number, length = 4) => bytes.toString("latin1", at, at + length);
/** Fails for a part that goes beyond the end. */
const part = (bytes: Buffer, from: number, to: number) => {
  if (to < from || to > bytes.length) throw new Unreadable();
  return bytes.subarray(from, to);
};

/** 2 to 8 for a turned or mirrored photo, otherwise 1. `tiff`: the block that EXIF consists of. */
function turnOf(tiff: Buffer): number {
  const little = name(tiff, 0, 2) === "II";
  if (tiff.length < 14 || (!little && name(tiff, 0, 2) !== "MM")) return 1;
  const two = (at: number) =>
    at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const list = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0; i < two(list); i++) {
    const at = list + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (two(at) === 0x0112) return two(at + 8) >= 2 && two(at + 8) <= 8 ? two(at + 8) : 1;
  }
  return 1;
}

/** The same block with nothing in it but the turn. */
const onlyTurn = (turn: number) =>
  Buffer.from([
    ...[0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1],
    ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0],
    ...[0, 0, 0, 0],
  ]);

const EXIF = "Exif\0\0";
/** Size, tables, and where the picture's own data begins: 0xC0 to 0xCF without 0xC8, 0xDA to 0xDD. */
const JPEG = new Set(
  [...Array(16).keys()].flatMap((i) => (i === 8 ? [] : [0xc0 + i])).concat(0xda, 0xdb, 0xdc, 0xdd),
);

function jpeg(bytes: Buffer): Buffer {
  const kept: Buffer[] = [];
  let turn = 1;
  let at = 2;
  for (;;) {
    if (bytes[at] !== 0xff) throw new Unreadable();
    while (bytes[at + 1] === 0xff) at++; // Fill bytes.
    const kind = bytes[at + 1];
    if (kind === undefined) throw new Unreadable();
    if (kind === 0xd9) break; // The end. What comes behind it isn't looked at.
    const end = at + 2 + part(bytes, at + 2, at + 4).readUInt16BE();
    const whole = part(bytes, at, end);
    if (kind === 0xe1 && name(whole, 4, 6) === EXIF && turn === 1)
      turn = turnOf(whole.subarray(10));
    if (kind === 0xe0 && name(whole, 4, 5) === "JFIF\0") {
      // Without the small preview that may stand in it.
      const short = Buffer.from(part(whole, 0, 18));
      short.writeUInt16BE(16, 2);
      short.fill(0, 16);
      kept.push(short);
    } else if (kind === 0xee && name(whole, 4, 5) === "Adobe") {
      // How the colours are stored, and nothing that may stand behind it.
      const short = Buffer.from(part(whole, 0, 16));
      short.writeUInt16BE(14, 2);
      kept.push(short);
    } else if (JPEG.has(kind)) kept.push(whole);
    at = end;
    if (kind !== 0xda) continue;
    // The picture's own data, up to the next marker.
    const from = at;
    while (at < bytes.length) {
      const next = bytes[at + 1]!;
      if (bytes[at] === 0xff && next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
      at++;
    }
    kept.push(part(bytes, from, at));
  }
  const exif = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from(EXIF), onlyTurn(turn)]);
  // Behind the format's own part, where that stands first.
  const first = kept[0]?.[1] === 0xe0 ? 1 : 0;
  if (turn !== 1) kept.splice(first, 0, exif);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...kept, Buffer.from([0xff, 0xd9])]);
}

/** Colours, see-through parts and movement. */
const PNG = new Set("IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB cICP sBIT acTL fcTL fdAT".split(" "));

function png(bytes: Buffer): Buffer {
  const kept = [part(bytes, 0, 8)];
  let turn = 1;
  for (let at = 8, last = false; !last;) {
    const size = part(bytes, at, at + 8).readUInt32BE();
    const whole = part(bytes, at, at + 12 + size);
    const kind = name(whole, 4);
    last = kind === "IEND";
    if (kind === "eXIf") turn = turnOf(whole.subarray(8, 8 + size));
    if (last && turn !== 1) {
      const named = Buffer.concat([Buffer.from("eXIf"), onlyTurn(turn)]);
      const made = Buffer.alloc(named.length + 8);
      made.writeUInt32BE(named.length - 4, 0);
      named.copy(made, 4);
      made.writeUInt32BE(Bun.hash.crc32(named), named.length + 4);
      kept.push(made);
    }
    if (PNG.has(kind)) kept.push(whole);
    at += whole.length;
  }
  return Buffer.concat(kept);
}

const WEBP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);

function webp(bytes: Buffer): Buffer {
  const kept: Buffer[] = [];
  let turn = 1;
  const end = 8 + part(bytes, 0, 12).readUInt32LE(4);
  part(bytes, 0, end);
  for (let at = 12; at + 8 <= end;) {
    const size = bytes.readUInt32LE(at + 4);
    const whole = Buffer.from(part(bytes, at, at + 8 + size + (size % 2)));
    const kind = name(whole, 0);
    if (kind === "EXIF") {
      const block = whole.subarray(8, 8 + size);
      turn = turnOf(name(block, 0, 6) === EXIF ? block.subarray(6) : block);
    }
    if (WEBP.has(kind)) kept.push(whole);
    at += whole.length;
  }
  const about = kept.find((one) => name(one, 0) === "VP8X");
  // It announces what follows: colour profile, details and remarks. Of those only the turn is left.
  if (about) about[8] = (about[8]! & ~0x2c) | (turn === 1 ? 0 : 0x08);
  if (about && turn !== 1) {
    const head = Buffer.from("EXIF\0\0\0\0");
    head.writeUInt32LE(onlyTurn(turn).length, 4);
    kept.push(Buffer.concat([head, onlyTurn(turn)]));
  }
  const all = Buffer.concat(kept);
  const start = Buffer.from("RIFF\0\0\0\0WEBP");
  start.writeUInt32LE(all.length + 4, 4);
  return Buffer.concat([start, all]);
}

function gif(bytes: Buffer): Buffer {
  const colours = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  /** Behind a row of blocks, each with its size in front, and an empty one at the end. */
  const behind = (at: number) => {
    while (part(bytes, at, at + 1)[0] !== 0) at += bytes[at]! + 1;
    return at + 1;
  };
  let at = 13 + colours(part(bytes, 0, 13)[10]!);
  const kept = [part(bytes, 0, at)];
  while (part(bytes, at, at + 1)[0] !== 0x3b) {
    const from = at;
    let needed = true;
    if (bytes[at] === 0x2c) at = behind(at + 11 + colours(part(bytes, at, at + 10)[9]!));
    else if (bytes[at] === 0x21) {
      const kind = part(bytes, at, at + 2)[1];
      // How long a picture stays, and how often the film runs.
      needed = kind === 0xf9 || (kind === 0xff && name(bytes, at + 3, 11) === "NETSCAPE2.0");
      at = behind(at + 2);
    } else throw new Unreadable();
    if (needed) kept.push(part(bytes, from, at));
  }
  return Buffer.concat([...kept, Buffer.from([0x3b])]);
}

const HOW: Record<string, (bytes: Buffer) => Buffer> = {
  "image/jpeg": jpeg,
  "image/png": png,
  "image/webp": webp,
  "image/gif": gif,
};

/** The picture and nothing else. Fails for a file whose parts can't be read. */
export function clean(bytes: Uint8Array): Uint8Array {
  const how = HOW[pictureType(bytes) ?? ""];
  if (!how) throw new Unreadable();
  try {
    return how(Buffer.from(bytes));
  } catch {
    throw new Unreadable(); // Whatever it was: it isn't sent.
  }
}

/** Whether its colours need the profile that comes with it. That may name a screen or a camera, so it
 *  goes too; the colours have to be converted first. A film would lose its movement by that. */
export function hasOwnColours(bytes: Uint8Array): boolean {
  const all = Buffer.from(bytes);
  const profile = all.includes("ICC_PROFILE\0") || all.includes("iCCP");
  return profile && !all.includes("sRGB IEC61966-2.1") && !all.includes("acTL");
}
