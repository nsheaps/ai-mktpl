// From the pairing code to the id of the call. The link does the same on its side, see "From the code to the keys".
// The code stays in memory. Nothing here writes or logs it.
import { hkdfSync, scrypt } from "node:crypto";
import { Refusal } from "./frames";

export const clean = (code: string): string => code.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function callId(code: string): Promise<string> {
  const cleaned = clean(code);
  if (cleaned.length < 12)
    throw new Refusal("bad-frame", "The code needs at least 12 letters and digits.");
  const stretched = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      cleaned,
      "agent-comms/1",
      32,
      { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
  const topic = Buffer.from(hkdfSync("sha256", stretched, "", "topic", 16)).toString("hex");
  return `c-${topic.slice(0, 16)}`;
}
