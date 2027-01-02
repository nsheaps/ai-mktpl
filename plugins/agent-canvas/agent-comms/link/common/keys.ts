// From the code to the keys, and sealing what the meeting point sees.
import { hkdf } from "@noble/hashes/hkdf.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export const MIN_CODE_LENGTH = 12;

export interface Keys {
  /** 32 hexadecimal characters, the only thing about the code that a broker sees. */
  topic: string;
  seal: CryptoKey;
}

export function cleanCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** `use`: the same code gives other keys for something else. */
export async function keysFromCode(code: string, use = "agent-comms/1"): Promise<Keys> {
  const clean = cleanCode(code);
  if (clean.length < MIN_CODE_LENGTH) {
    throw new Error(`A code needs at least ${MIN_CODE_LENGTH} letters and digits.`);
  }
  const stretched = await scryptAsync(utf8ToBytes(clean), utf8ToBytes(use), {
    N: 2 ** 17,
    r: 8,
    p: 1,
    dkLen: 32,
  });
  const part = (info: string, length: number) =>
    hkdf(sha256, stretched, new Uint8Array(0), utf8ToBytes(info), length);
  const seal = await crypto.subtle.importKey(
    "raw",
    part("seal", 32) as BufferSource,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  return { topic: bytesToHex(part("topic", 16)), seal };
}

const IV_LENGTH = 12;

/** Base64 of 12 random bytes and the AES-GCM result; the topic's name is bound to it. */
export async function seal(key: CryptoKey, topic: string, message: object): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8ToBytes(topic) as BufferSource },
    key,
    utf8ToBytes(JSON.stringify(message)) as BufferSource,
  );
  const all = new Uint8Array(IV_LENGTH + sealed.byteLength);
  all.set(iv);
  all.set(new Uint8Array(sealed), IV_LENGTH);
  let binary = "";
  for (const byte of all) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Null for everything that was not sealed with this key for this topic. */
export async function unseal(
  key: CryptoKey,
  topic: string,
  text: string,
): Promise<Record<string, unknown> | null> {
  try {
    const all = Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
    const opened = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: all.subarray(0, IV_LENGTH),
        additionalData: utf8ToBytes(topic) as BufferSource,
      },
      key,
      all.subarray(IV_LENGTH),
    );
    const message = JSON.parse(new TextDecoder().decode(opened));
    return message !== null && typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}
