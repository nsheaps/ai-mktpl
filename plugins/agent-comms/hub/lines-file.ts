// A file of JSON lines that is only added to, and survives being killed in the middle of a line.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type Frame, isObject } from "./frames";

export class LinesFile {
  private torn = false;

  constructor(readonly path: string) {}

  read(): Frame[] {
    if (!existsSync(this.path)) return [];
    const content = readFileSync(this.path, "utf8");
    this.torn = content.length > 0 && !content.endsWith("\n");
    const found: Frame[] = [];
    for (const line of content.split("\n")) {
      if (!line) continue;
      try {
        const value: unknown = JSON.parse(line);
        if (isObject(value)) found.push(value);
      } catch {
        // The last line of a process that was killed while writing. It was never confirmed to anybody.
      }
    }
    return found;
  }

  add(...values: Frame[]): void {
    if (values.length === 0) return;
    const start = this.torn ? "\n" : "";
    const lines = start + values.map((v) => `${JSON.stringify(v)}\n`).join("");
    // With a full disk only a part of it may be written. The next line must not continue that one.
    this.torn = true;
    appendFileSync(this.path, lines, { mode: 0o600 });
    this.torn = false;
  }

  /** Writes the whole file anew; a crash in between leaves the old one. */
  replace(values: Frame[]): void {
    writeFileSync(`${this.path}.new`, values.map((v) => `${JSON.stringify(v)}\n`).join(""), {
      mode: 0o600,
    });
    renameSync(`${this.path}.new`, this.path);
    this.torn = false;
  }
}
