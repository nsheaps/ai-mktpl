import { bytes, RATE, samples } from "./frames.ts";

/**
 * Reads 16 kHz mono 16-bit WAV. Walks the chunks, because `say` puts about 4 kB of padding
 * before the sound; a fixed header length would read that as noise.
 */
export function readWav(file: Buffer): Int16Array {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE")
    throw new Error("Not a WAV file.");
  let known = false;
  for (let at = 12; at + 8 <= file.length;) {
    const name = file.toString("latin1", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const body = at + 8;
    if (name === "fmt ") {
      const [format, channels, rate, bits] = [
        file.readUInt16LE(body),
        file.readUInt16LE(body + 2),
        file.readUInt32LE(body + 4),
        file.readUInt16LE(body + 14),
      ];
      if (format !== 1 || channels !== 1 || rate !== RATE || bits !== 16)
        throw new Error(
          "The WAV file must be 16 kHz, mono, 16 bit. Convert it: afconvert -f WAVE -d LEI16@16000 -c 1 in.wav out.wav",
        );
      known = true;
    } else if (name === "data") {
      if (!known) throw new Error("The WAV file has no format.");
      return samples(file.subarray(body, Math.min(file.length, body + size)));
    }
    at = body + size + (size & 1);
  }
  throw new Error("The WAV file has no sound.");
}

export function writeWav(pcm: Int16Array): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + pcm.byteLength, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([head, bytes(pcm)]);
}
