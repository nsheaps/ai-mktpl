// The room's code and the key to sign with stay the same through a restart, so an open page finds the
// program again. Both lie only in files that this user alone can read, outside of any repository.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { toHash } from "./signed.ts";

export type Room = { code: string; publicKey: string; signWith: CryptoKey };
type Stored = { code: string; key: JsonWebKey };

export const defaultFolder = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "agent-canvas", "live");

async function fresh(): Promise<Stored> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return {
    code: randomBytes(16).toString("hex"),
    key: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

/** Whole or not at all, so that a break in between doesn't cost the key. */
export async function save(file: string, text: string): Promise<void> {
  await rm(`${file}.new`, { force: true });
  await writeFile(`${file}.new`, text, { mode: 0o600 });
  await rename(`${file}.new`, file);
}

/** `renew`: makes a new code, so a link given out before no longer opens anything. */
export async function openRoom(folder: string, renew?: "code"): Promise<Room> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "room.json");
  let stored: Stored;
  try {
    stored = JSON.parse(await readFile(file, "utf8")) as Stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(
        `The room in ${file} can't be read. Without that file, the next "start" makes a new one, and a new link.`,
      );
    stored = await fresh();
    await save(file, JSON.stringify(stored));
  }
  if (renew === "code") {
    stored = { ...stored, code: (await fresh()).code };
    await save(file, JSON.stringify(stored));
  }
  const signWith = await crypto.subtle.importKey("jwk", stored.key, "Ed25519", false, ["sign"]);
  return { code: stored.code, publicKey: stored.key.x!, signWith };
}

/** The port of the local page stays the same, so that an open page finds the program again. */
export class PortFile {
  private readonly file: string;
  constructor(folder: string) {
    this.file = join(folder, "port.txt");
  }

  async get(): Promise<number | undefined> {
    const port = Number(await readFile(this.file, "utf8").catch(() => ""));
    return Number.isInteger(port) && port > 1023 && port < 65_536 ? port : undefined;
  }

  set(port: number): Promise<void> {
    return save(this.file, String(port));
  }
}

/** The whole link goes into a file, never onto the screen or into a log. Returns the file's name. */
export async function writeLink(folder: string, page: string, room: Room): Promise<string> {
  const file = join(folder, "link.txt");
  await rm(file, { force: true });
  await save(file, `${page}#${toHash(room.code, room.publicKey)}`);
  return file;
}
