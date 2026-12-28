// The form of a Cast message on the wire: four bytes of length, then one protobuf message.
// Fields as in Chromium's cast_channel.proto: 1 version, 2 source, 3 destination, 4 namespace,
// 5 kind of payload (0 is text), 6 text.

export type Message = { source: string; destination: string; namespace: string; text: string };

/** Cast allows 64 KiB for a message. */
const LONGEST = 64 * 1024;

function varint(value: number): number[] {
  const bytes: number[] = [];
  for (; value > 127; value >>>= 7) bytes.push((value & 127) | 128);
  return [...bytes, value];
}

export function encode({ source, destination, namespace, text }: Message): Buffer {
  const field = (number: number, value: string) => {
    const bytes = Buffer.from(value);
    return Buffer.concat([Buffer.from([(number << 3) | 2, ...varint(bytes.length)]), bytes]);
  };
  const body = Buffer.concat([
    Buffer.from([1 << 3, 0]),
    field(2, source),
    field(3, destination),
    field(4, namespace),
    Buffer.from([5 << 3, 0]),
    field(6, text),
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

function decode(body: Buffer): Message {
  const texts: Record<number, string> = {};
  let at = 0;
  const number = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = body[at++];
      if (byte === undefined) break;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("Not a Cast message");
  };
  while (at < body.length) {
    const tag = number();
    if ((tag & 7) === 0) number();
    else if ((tag & 7) === 2) {
      const end = number() + at;
      if (end > body.length) throw new Error("Not a Cast message");
      texts[tag >>> 3] = body.toString("utf8", at, end);
      at = end;
    } else throw new Error("Not a Cast message");
  }
  return {
    source: texts[2] ?? "",
    destination: texts[3] ?? "",
    namespace: texts[4] ?? "",
    text: texts[6] ?? "",
  };
}

/** Puts messages together from the pieces in which they arrive. */
export class Reader {
  private rest = Buffer.alloc(0);

  read(piece: Buffer): Message[] {
    this.rest = Buffer.concat([this.rest, piece]);
    const messages: Message[] = [];
    while (this.rest.length >= 4) {
      const end = 4 + this.rest.readUInt32BE();
      if (end > 4 + LONGEST) throw new Error("Not a Cast message");
      if (this.rest.length < end) break;
      messages.push(decode(this.rest.subarray(4, end)));
      this.rest = this.rest.subarray(end);
    }
    return messages;
  }
}
