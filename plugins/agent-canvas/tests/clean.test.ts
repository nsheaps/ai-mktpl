// What stays of a picture when its details are taken out. All of them are made up, also place and device.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { clean, hasOwnColours } from "../live/clean.ts";
import { Pictures } from "../live/pictures.ts";

const SECRETS = ["Example Camera", "2001:02:03", "N\0\0\0", "A remark", "behind the end"];
const none = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  return SECRETS.filter((one) => text.includes(one));
};

/** Details as a phone writes them: device, turn, time and place. */
function details(turn: number): Buffer {
  const text = (value: string) => Buffer.from(`${value}\0`);
  const numbers = (...all: number[]) => {
    const made = Buffer.alloc(all.length * 4);
    all.forEach((one, i) => made.writeUInt32BE(one, i * 4));
    return made;
  };
  const list = (at: number, entries: [number, number, number, Buffer][]) => {
    const [head, more]: [Buffer, Buffer[]] = [Buffer.alloc(2 + entries.length * 12 + 4), []];
    head.writeUInt16BE(entries.length);
    let next = at + head.length;
    entries.forEach(([tag, type, count, value], i) => {
      const place = 2 + i * 12;
      head.writeUInt16BE(tag, place);
      head.writeUInt16BE(type, place + 2);
      head.writeUInt32BE(count, place + 4);
      if (value.length <= 4) return void value.copy(head, place + 8);
      head.writeUInt32BE(next, place + 8);
      more.push(value);
      next += value.length;
    });
    return Buffer.concat([head, ...more]);
  };
  const first = (place: number) =>
    list(8, [
      [0x0110, 2, 15, text("Example Camera")],
      [0x0112, 3, 1, Buffer.from([0, turn])],
      [0x0132, 2, 20, text("2001:02:03 04:05:06")],
      [0x8825, 4, 1, numbers(place)],
    ]);
  const at = 8 + first(0).length;
  const place = list(at, [
    [1, 2, 2, text("N")],
    [2, 5, 3, numbers(12, 1, 34, 1, 56, 1)],
    [3, 2, 2, text("E")],
    [4, 5, 3, numbers(65, 1, 43, 1, 21, 1)],
  ]);
  return Buffer.concat([Buffer.from("MM\0*"), numbers(8), first(at), place]);
}

const chunk = (kind: string, data: Uint8Array) => {
  const named = Buffer.concat([Buffer.from(kind), data]);
  const [size, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(Bun.hash.crc32(named));
  return Buffer.concat([size, named, crc]);
};
/** Wide, left red, right blue. */
function png(width: number, height: number, ...more: Buffer[]): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const row = Buffer.concat([
    Buffer.of(0),
    ...Array.from({ length: width }, (_, x) =>
      Buffer.from(x < width / 2 ? [255, 0, 0] : [0, 0, 255]),
    ),
  ]);
  const start = Buffer.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const data = deflateSync(Buffer.concat(Array(height).fill(row)));
  return Buffer.concat([
    start,
    chunk("IHDR", head),
    ...more,
    chunk("IDAT", data),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const segment = (kind: number, data: Buffer) => {
  const head = Buffer.from([0xff, kind, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
/** Colours stored as brightness and two differences, as in nearly every JPEG. */
const ADOBE = Buffer.concat([Buffer.from("Adobe"), Buffer.from([0, 100, 0, 0, 0, 0, 1])]);
const withDetails = (jpeg: Buffer, turn: number) =>
  Buffer.concat([
    jpeg.subarray(0, 2),
    segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), details(turn)])),
    segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x>Example Camera</x>")),
    segment(0xed, Buffer.from("Photoshop 3.0\0A remark")),
    segment(0xfe, Buffer.from("A remark")),
    // Nobody is known to put something there. It goes all the same.
    ...[0x02, 0xee, 0xf0, 0xfd].map((kind) => segment(kind, Buffer.from("A remark"))),
    segment(0xee, Buffer.concat([ADOBE, Buffer.from("A remark")])),
    jpeg.subarray(2),
    Buffer.from("behind the end"),
  ]);

async function sips(from: Uint8Array, ending: string, ...how: string[]): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), "agent-canvas-clean-"));
  try {
    const [a, b] = [join(folder, `a${ending}`), join(folder, "b")];
    await Bun.write(a, from);
    const quiet = { stdin: "ignore", stdout: "ignore", stderr: "ignore" } as const;
    expect(await Bun.spawn(["/usr/bin/sips", ...how, a, "--out", b], quiet).exited).toBe(0);
    return Buffer.from(await Bun.file(b).arrayBuffer());
  } finally {
    await rm(folder, { recursive: true });
  }
}
/** The pixels, as the Mac reads them. */
const pixels = async (from: Uint8Array) =>
  (await sips(from, "", "-s", "format", "bmp")).subarray(54).toString("hex");
const turned = (bytes: Uint8Array) => {
  const all = Buffer.from(bytes);
  const at = all.indexOf(Buffer.from([0x01, 0x12, 0, 3, 0, 0, 0, 1]));
  return at < 0 ? 1 : all.readUInt16BE(at + 8);
};
const mac = test.skipIf(process.platform !== "darwin");

mac("a photo: only the picture and its turn stay", async () => {
  const plain = await sips(png(40, 20), "", "-s", "format", "jpeg");
  const photo = withDetails(plain, 6);
  expect(none(photo)).toEqual(SECRETS);
  const cleaned = clean(photo);
  expect(none(cleaned)).toEqual([]);
  expect(turned(cleaned)).toBe(6);
  expect(Buffer.from(cleaned).includes(segment(0xee, ADOBE))).toBe(true);
  expect(await pixels(cleaned)).toBe(await pixels(photo));
  // One that isn't turned has no details at all.
  expect(Buffer.from(clean(withDetails(plain, 1))).includes("Exif")).toBe(false);
  // Cleaning a clean one changes nothing.
  expect(Buffer.from(clean(cleaned)).equals(Buffer.from(cleaned))).toBe(true);
});

mac(
  "a photo that is made smaller and has colours of its own comes clean and turned, too",
  async () => {
    const p3 = "/System/Library/ColorSync/Profiles/Display P3.icc";
    const plain = await sips(png(40, 20), "", "-s", "format", "jpeg", "-m", p3);
    // Its name stands there with two bytes a letter.
    const named = Buffer.from("Display P3", "utf16le").subarray(0, -1);
    expect([hasOwnColours(plain), plain.includes(named)]).toEqual([true, true]);
    // So long that it has to be made smaller: a part that the format allows and nobody needs.
    const long = Array(12).fill(segment(0xed, Buffer.alloc(65_000, "A remark")));
    const photo = withDetails(Buffer.concat([plain.subarray(0, 2), ...long, plain.subarray(2)]), 6);
    const said: string[] = [];
    const pictures = new Pictures(undefined, (text) => said.push(text));
    const file = await pictures.take(`data:image/jpeg;base64,${photo.toString("base64")}`);
    expect(said).toEqual([]);
    const sent = Buffer.from(pictures.files.get(file)!, "base64");
    expect(none(sent)).toEqual([]);
    expect([hasOwnColours(sent), sent.includes("ICC_PROFILE"), sent.includes(named)]).toEqual([
      false,
      false,
      false,
    ]);
    // Turned once and not twice: still wide in the file, with its turn beside it.
    expect(turned(sent)).toBe(6);
    // Read from the file itself, because the Mac's tool turns a picture when it makes a BMP of it.
    const size = sent.indexOf(Buffer.from([0xff, 0xc0]));
    expect([sent.readUInt16BE(size + 7), sent.readUInt16BE(size + 5)]).toEqual([40, 20]);
  },
);

test("PNG: remarks, time and details go, the turn stays", () => {
  const text = chunk("tEXt", Buffer.from("Comment\0A remark"));
  const more = [
    chunk("eXIf", details(3)),
    text,
    chunk("tIME", Buffer.alloc(7)),
    chunk("zzZz", text),
  ];
  const cleaned = clean(Buffer.concat([png(4, 2, ...more), Buffer.from("behind the end")]));
  expect(none(cleaned)).toEqual([]);
  expect(turned(cleaned)).toBe(3);
  expect(Buffer.from(clean(png(4, 2, ...more.slice(1)))).equals(png(4, 2))).toBe(true);
});

test("GIF: remarks and foreign parts go, the film stays", () => {
  const head = Buffer.concat([
    Buffer.from("GIF89a"),
    Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]),
  ]);
  const loop = Buffer.concat([
    Buffer.from([0x21, 0xff, 11]),
    Buffer.from("NETSCAPE2.0"),
    Buffer.from([3, 1, 0, 0, 0]),
  ]);
  const image = Buffer.from([
    0x21, 0xf9, 4, 0, 5, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0,
  ]);
  const remark = Buffer.concat([
    Buffer.from([0x21, 0xfe, 8]),
    Buffer.from("A remark"),
    Buffer.of(0),
  ]);
  const foreign = Buffer.concat([
    Buffer.from([0x21, 0xff, 11]),
    Buffer.from("XMP DataXMP"),
    Buffer.from([14]),
    Buffer.from("Example Camera"),
    Buffer.of(0),
  ]);
  const end = Buffer.of(0x3b);
  const all = Buffer.concat([
    head,
    loop,
    remark,
    image,
    foreign,
    image,
    end,
    Buffer.from("behind the end"),
  ]);
  expect(Buffer.from(clean(all)).equals(Buffer.concat([head, loop, image, image, end]))).toBe(true);
});

test("WebP: details and profile go, and it no longer announces them", () => {
  const part = (kind: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return Buffer.concat([Buffer.from(kind), size, data, Buffer.alloc(data.length % 2)]);
  };
  const file = (...parts: Buffer[]) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(4 + Buffer.concat(parts).length);
    return Buffer.concat([Buffer.from("RIFF"), size, Buffer.from("WEBP"), ...parts]);
  };
  const about = (flags: number) => part("VP8X", Buffer.from([flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const picture = part("VP8L", Buffer.from([0x2f, 0, 0, 0, 0]));
  const more = (turn: number) => [
    part("EXIF", details(turn)),
    part("XMP ", Buffer.from("A remark")),
  ];
  const all = file(about(0x3c), part("ICCP", Buffer.from("Example Camera")), picture, ...more(1));
  expect(Buffer.from(clean(all)).equals(file(about(0x10), picture))).toBe(true);
  const still = clean(file(about(0x1c), picture, ...more(6)));
  expect([none(still), turned(still), still[20]]).toEqual([[], 6, 0x18]);
});

test("what can't be read isn't sent", () => {
  const right = png(4, 2);
  const broken = [
    right.subarray(0, right.length - 14),
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1]),
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 7, 7]),
    Buffer.from("GIF89a"),
    Buffer.from("RIFF\xff\xff\0\0WEBPVP8 ", "latin1"),
    Buffer.from("no picture"),
  ];
  for (const one of broken) expect(() => clean(one)).toThrow("isn't sent");
});
