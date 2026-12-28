/** Something went wrong in a way the reader can act on: only the sentence is printed. */
export class Plain extends Error {
  constructor(
    message: string,
    /** 1: it didn't work. 2: refused, or asked for wrongly; nothing was done. */
    readonly exit: 1 | 2 = 1,
  ) {
    super(message);
  }
}

/** For names that a device gives: nothing that changes what the terminal shows, and not endless. */
export function clean(text: string): string {
  const plain = text.replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/gu, " ").trim();
  const letters = [...plain];
  return letters.length > 80 ? `${letters.slice(0, 80).join("")}…` : plain;
}
