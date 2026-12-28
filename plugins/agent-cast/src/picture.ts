// Where the picture comes from: a file, or a page as Chrome without a window sees it.
import { stat } from "node:fs/promises";
import { checkAddress } from "./address.ts";
import { findChrome } from "./chrome.ts";
import { Page } from "./page.ts";
import { Plain } from "./plain.ts";

export type Picture = { bytes: Uint8Array<ArrayBuffer>; type: string };

const LARGEST = 20 * 1024 * 1024;
/** By the first bytes, not the name: no other file may leave the Mac. */
function typeOf(bytes: Uint8Array): string | undefined {
  const start = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF.{4}WEBP/s.test(start)) return "image/webp";
  return undefined;
}

export async function pictureFrom(what: string, signal: AbortSignal): Promise<Picture> {
  const file = await stat(what).catch(() => undefined);
  if (!file) return pageAsPicture(checkAddress(what), signal);
  if (!file.isFile()) throw new Plain("This is not a file.", 2);
  if (file.size > LARGEST) throw new Plain("The picture is larger than 20 MB.", 2);
  return picture(await Bun.file(what).bytes());
}

function picture(bytes: Uint8Array<ArrayBuffer>): Picture {
  const type = typeOf(bytes);
  if (!type) throw new Plain("Only PNG, JPEG, GIF and WebP pictures can be shown.", 2);
  return { bytes, type };
}

async function pageAsPicture(url: URL, signal: AbortSignal): Promise<Picture> {
  // Without a window. With its casting on, Chrome would look for Cast devices by itself.
  const options = [
    "--headless=new",
    "--mute-audio",
    "--disable-features=MediaRouter",
    "--disable-background-networking",
  ];
  const page = await Page.open(findChrome(), url, signal, options);
  try {
    return picture(await page.picture());
  } finally {
    await page.close();
  }
}
