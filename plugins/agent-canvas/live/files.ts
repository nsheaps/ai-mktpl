// Topics for "Come back to" out of a folder: one Markdown file each, with the facts at the top. Whoever
// writes such a file has nothing else to do; the list beside it sees each change within a second.
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { topicsOf } from "./back.ts";

type Raw = Record<string, unknown>;

/** The words in the files, and what they are for the list. "later" isn't handed over at all. */
const STATES: Record<string, string | undefined> = {
  ...{ open: "open", waiting: "waiting", changing: "changing", changed: "changed" },
  ...{ approved: "approved", answered: "done", done: "done", later: "" },
};
const PICTURES = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"];
/** Finished files stay in the folder for good, but the list needs only the last ones. */
const DONE = 20;

/** In double or single quotes or without, and without a comment behind it. */
function valueOf(text: string): string {
  const [, double, single] = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')/.exec(text) ?? [];
  if (double !== undefined) return double.replace(/\\(.)/g, "$1");
  if (single !== undefined) return single.replaceAll("''", "'");
  return text.replace(/(^|\s+)#.*$/, "").trim();
}

/** Each fact stands in one line. Only what is listed under `show` is ever shown. */
function factsOf(head: string): { facts: Map<string, string>; show: string[] } {
  const facts = new Map<string, string>();
  const show: string[] = [];
  let last = "";
  for (const line of head.split("\n")) {
    const [, item] = /^\s*- +(.*)$/.exec(line) ?? [];
    const [, key, value] = /^([^\s:#-][^:]*):(?:\s+(.*))?$/.exec(line) ?? [];
    if (key) facts.set((last = key.trim()), valueOf(value ?? ""));
    else if (item && last === "show") show.push(/^["']/.test(item) ? valueOf(item) : item.trim());
  }
  return { facts, show };
}

/** An address, its sign-in part, and what stands behind `?` or `#`. That goes up to the next space. Only
 *  the signs at its very end stay, because Markdown may close a link or code with them. */
const ADDRESS =
  /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s<>"/?#]*@)?([^\s<>"?#]*)(?:[?#][^\s<>"]*?(?=[)\]`'’”*_.,;:!?]*(?:[\s<>"]|$)))?/gi;

/** Whoever has the canvas link can read everything on it. A code or key in an address, such as that of a
 *  call, stands behind `#` or `?` or before the `@`. */
const withoutCodes = (text: string) => text.replace(ADDRESS, "$1$2");

/** An SVG beside the files. Never one from elsewhere on this Mac, also not through a link. */
async function drawing(folder: string, name: string): Promise<string> {
  const [inside, path] = [await realpath(join(folder, "show")), await realpath(join(folder, name))];
  if (!path.startsWith(inside + sep)) throw new Error("a drawing isn't in the folder");
  return `data:image/svg+xml;base64,${(await readFile(path)).toString("base64")}`;
}

/** As the page's reader takes it: nothing but a language behind it. */
const FENCE = /^\s*(```+|~~~+)\s*[\w+-]*\s*$/;

/** `- [ ] You: …` and `- [x] Me: …` are the steps, and all else is the text. In a block of code nothing
 *  has a meaning, so a remark there isn't taken for the title. Only the user's answer ends the text
 *  wherever it stands: it must never be shown because a block above it isn't closed. */
function bodyOf(body: string, ask: string): { text: string; steps: Raw[] } {
  const steps: Raw[] = [];
  const kept: string[] = [];
  const lines = body.split(/^\s*## Answer/m)[0]!.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line)?.[1];
    const end = fence ? lines.findIndex((one, at) => at > i && one.trim().startsWith(fence)) : -1;
    if (end > 0) {
      kept.push(...lines.slice(i, end + 1));
      i = end;
      continue;
    }
    const [, done, whose, step] = /^- \[([ x])\] (You|Me): (.*)$/.exec(line) ?? [];
    if (step)
      steps.push({
        ...{ who: whose === "You" ? "you" : "agent", text: step.replaceAll("**", "") },
        state: done === "x" ? "done" : "open",
      });
    // The title is shown already, and so is the question.
    else if (!line.startsWith("# ") && line.trim() !== ask) kept.push(line);
  }
  return { text: kept.join("\n").trim(), steps };
}

/** No topic for one that is put aside. `missing`: what isn't shown, without its address. */
async function read(
  folder: string,
  file: string,
  from?: string,
): Promise<{ topic?: Raw; missing: string[] }> {
  const path = join(folder, file);
  const all = (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
  const [, head, body] = /^---\n(.*?)\n---(?:\n(.*))?$/s.exec(all) ?? [];
  if (head === undefined) throw new Error("the facts at the top are missing");
  const { facts, show } = factsOf(head);
  const fact = (key: string) => facts.get(key) ?? "";
  const state = STATES[fact("state")];
  if (state === undefined) throw new Error("its state isn't known");
  if (!state) return { missing: [] };
  const { text, steps } = bodyOf(withoutCodes(body ?? ""), withoutCodes(fact("ask")));
  const pictures: Raw[] = [];
  const others: string[] = [];
  const missing: string[] = [];
  let view = "";
  for (const one of show) {
    const [src = "", said = ""] = one.split(/\s*\|\s*/, 2);
    const caption = withoutCodes(said);
    const web = URL.canParse(src) ? new URL(src) : undefined;
    const isPicture = web && PICTURES.includes(extname(web.pathname).toLowerCase());
    if (src.startsWith("view:")) view = src.slice(5).trim();
    else if (src.startsWith("show/"))
      try {
        pictures.push({ src: await drawing(folder, src), text: caption });
      } catch {
        // The question is still there for the user.
        missing.push("a drawing isn't in the folder");
        others.push(`- ${caption || "A drawing"} (is missing)`);
      }
    else if (isPicture && from && web.href.startsWith(from))
      pictures.push({ src: web.href, text: caption });
    // Not a picture that may be fetched, so it's said where it is.
    else if (web?.protocol === "https:") {
      const at = withoutCodes(web.href);
      others.push(caption ? `- ${caption}: ${at}` : `- ${at}`);
    } else {
      missing.push("something under show is neither a drawing nor an https address");
      if (caption) others.push(`- ${caption}`);
    }
  }
  const topic = {
    ...{
      id: file.slice(0, -3),
      title: withoutCodes(fact("title")),
      kind: fact("kind"),
      since: fact("since"),
    },
    ...{
      state,
      question: withoutCodes(fact("ask")),
      text: [text, others.join("\n")].filter(Boolean).join("\n\n"),
      steps,
    },
    ...{ pictures, crop: fact("crop") === "true", view },
    ...(state === "done" && { doneAt: (await stat(path)).mtimeMs }),
  };
  topicsOf([topic]); // One that doesn't fit mustn't stop the others.
  return { topic, missing };
}

export class TopicFiles {
  private known = new Map<string, Raw>();
  private readonly said = new Map<string, string>();

  constructor(
    private readonly folder: string,
    private readonly say: (text: string) => void,
    /** Pictures may be fetched from addresses that begin like this. */
    private readonly from?: string,
  ) {}

  /** Once for each reason, not every second. */
  private tell(file: string, why: string): void {
    if (why && this.said.get(file) !== why) this.say(`problem: the topic in ${file}: ${why}`);
    this.said.set(file, why);
  }

  async read(): Promise<Raw[]> {
    const names = await readdir(this.folder).catch(() => {
      throw new Error("the folder with the topics can't be read");
    });
    const files = names.filter((name) => /^[^\s.]\S*\.md$/.test(name));
    const now = new Map<string, Raw>();
    await Promise.all(
      files.map(async (file) => {
        try {
          const { topic, missing } = await read(this.folder, file, this.from);
          if (topic) now.set(file, topic);
          this.tell(file, [...new Set(missing)].join("; "));
        } catch (error) {
          // Perhaps it's being written at this moment. Then the topic mustn't vanish from the screen.
          const before = this.known.get(file);
          if (before) now.set(file, before);
          const code = (error as NodeJS.ErrnoException).code;
          const why = code ? "it can't be read" : (error as Error).message;
          this.tell(file, before ? `${why}; its last state stays` : why);
        }
      }),
    );
    this.known = now;
    const all = [...now.values()];
    const done = all.filter((one) => one.state === "done");
    const last = new Set(
      done.toSorted((a, b) => Number(b.doneAt) - Number(a.doneAt)).slice(0, DONE),
    );
    return all.filter((one) => one.state !== "done" || last.has(one));
  }
}
