// Which messages were sent with a `key`, so that a repeat makes no second one.
import { type Frame, isObject } from "./frames";

/** One message to one receiver. It is stored in the same line as the message itself. */
export interface Sent {
  from: string;
  key: string;
  /** What `to` said for this receiver: its name, its id or both. */
  names: string[];
}

export interface Known {
  message: string;
  /** The same for each repeat. Not there for a message from before there was one. */
  uuid?: string;
  at: number;
  to: string;
  sent: Sent;
}

export class Keys {
  /** By sender and key, since each receiver has a message of its own. */
  private known = new Map<string, Known[]>();

  load(lines: Frame[]): void {
    for (const { op, key, at, to, once, uuid, frame } of lines)
      if ((op === "add" || op === "once") && isObject(once))
        this.add({
          message: String(key),
          uuid: (uuid ?? (isObject(frame) ? frame.uuid : undefined)) as string | undefined,
          at: Number(at),
          to: String(to),
          sent: once as unknown as Sent,
        });
  }

  /** For the file when it is written anew. The message itself may be gone from it by then. */
  lines(): Frame[] {
    return [...this.known.values()]
      .flat()
      .map(({ message: key, sent: once, ...rest }) => ({ op: "once", key, once, ...rest }));
  }

  add(known: Known): void {
    const id = idOf(known.sent.from, known.sent.key);
    this.known.set(id, [...(this.known.get(id) ?? []), known]);
  }

  of(from: string, key: string): Known[] {
    return this.known.get(idOf(from, key)) ?? [];
  }

  hasUuid(uuid: string): boolean {
    return [...this.known.values()].flat().some((known) => known.uuid === uuid);
  }

  expire(before: number): void {
    for (const [id, all] of this.known) {
      const left = all.filter((known) => known.at >= before);
      if (left.length > 0) this.known.set(id, left);
      else this.known.delete(id);
    }
  }
}

const idOf = (from: string, key: string) => `${from} ${key}`;
