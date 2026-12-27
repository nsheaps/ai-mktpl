/** Makes the pieces that are spoken from a text, and remembers how far each reaches into it. */

/** `to`: number of characters of the original text that are done once this piece was heard. */
export type Piece = { spoken: string; to: number };

const LONG = 220;

export function pieces(text: string, form: "spoken" | "written"): Piece[] {
  const found = form === "spoken" ? sentences(text, 0) : written(text);
  return found.filter((piece) => /[\p{L}\p{N}]/u.test(piece.spoken));
}

function written(text: string): Piece[] {
  const result: Piece[] = [];
  const lines = text.split("\n");
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const from = at;
    at += line.length + 1;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      while (i + 1 < lines.length) {
        const next = lines[++i]!;
        at += next.length + 1;
        if (next.trim().startsWith(fence) && next.trim().replaceAll(fence[0]!, "") === "") break;
      }
      result.push({ spoken: "There is code in the chat.", to: Math.min(at, text.length) });
    } else if (
      line.includes("|") &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")
    ) {
      while (i + 1 < lines.length && lines[i + 1]!.includes("|")) at += lines[++i]!.length + 1;
      result.push({ spoken: "There is a table in the chat.", to: Math.min(at, text.length) });
    } else if (!/^\s*([-*_]\s*){3,}$/.test(line)) {
      result.push(...sentences(line, from).map((p) => ({ ...p, spoken: plain(p.spoken) })));
    }
  }
  return result;
}

/** One line of Markdown as it is said. */
export function plain(line: string): string {
  return line
    .replace(/^\s*(>\s*)*/, "")
    .replace(/^(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?)/, "")
    .replace(/<br\b[^>]*>/gi, " ")
    .replace(/<!--.*?-->|<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/([^\s/>)]+)[^\s>)]*>?/g, "a link to $1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[^\p{L}\p{N}])[*_](\S(?:.*?\S)?)[*_](?![\p{L}\p{N}])/gu, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+.!|~-])/g, "$1")
    .replace(
      /([\p{L}\p{N}_-]{2,})\.([a-z][a-z0-9]{0,4})\b(?!\.?[a-z])/gu,
      (_, before, ending) =>
        `${before} dot ${/[aeiouy]/.test(ending) ? ending : ending.toUpperCase().split("").join(" ")}`,
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Cuts after sentences, so that the first sound doesn't wait for the last word. */
function sentences(text: string, offset: number): Piece[] {
  const result: Piece[] = [];
  let from = 0;
  const cut = (to: number) => {
    if (text.slice(from, to).trim() !== "")
      result.push({ spoken: text.slice(from, to).replace(/\s+/g, " ").trim(), to: offset + to });
    from = to;
  };
  for (const match of text.matchAll(/[.!?…:;]+["')\]*_]*\s+|\n+/g)) {
    const end = match.index + match[0].length;
    const strong = /[.!?…\n]/.test(match[0]);
    const short = /(^|\s)(\p{L}|\d+|e\.g|i\.e|Dr|Mr|Mrs|Ms|vs|etc|approx)$/u.test(
      text.slice(from, match.index),
    );
    if (match[0].includes("\n") || (strong && !short) || end - from > LONG) cut(end);
  }
  cut(text.length);
  return result;
}
