// The code that connects two computers: any text that both have, typed or printed by a command.
import { hkdfSync } from "node:crypto";

/** Of the codes that are made here. Without letters that look like digits. 26 of them are 130 random bits. */
export const LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
export const LENGTH = 26;
const SHORT = 12;

export const SHORT_CODE =
  "This code is short: whoever guesses it can connect as your other computer. A longer one is safer.";

/** One that was made here, however it was typed. Nothing if it is another one. */
function madeHere(given: string): string | undefined {
  const code = given
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/o/g, "0")
    .replace(/[il]/g, "1");
  return code.length === LENGTH && [...code].every((c) => LETTERS.includes(c)) ? code : undefined;
}

/** What the connection gets, the same for the same code on both computers. Nothing if there is no code. */
export function readCode(given: string): { code: string; isShort: boolean } | undefined {
  const text = given
    .replace(/\p{Cc}/gu, "")
    .normalize("NFC")
    .trim();
  if (!text) return undefined;
  const isShort = text.replace(/[^\p{L}\p{N}]/gu, "").length < SHORT;
  // The connection reads a code without case and signs, and wants a longer one.
  const hash = () => hkdfSync("sha256", text, "", "agent-comms-computers/1", 32);
  return { code: madeHere(text) ?? Buffer.from(hash()).toString("hex"), isShort };
}
