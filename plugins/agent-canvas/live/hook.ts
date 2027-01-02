// Runs whenever a message reaches a session, and tells the one that started the canvas which number is
// open there. A tap alone wakes nobody. It never fails, so it can't disturb a session.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
// It only imports what lies in this plugin's own folder: an installed plugin has no other beside it.
import { OPEN_NOW, RunningFile } from "../src/running.ts";
import { defaultFolder } from "./keys.ts";

/** The message shouldn't wait for a canvas that hangs. */
const MOST_MS = 1000;

const NOTHING = "Nothing is open on the canvas any more.";

/** What the session should hear with this message: a line, or "" if it knows already. */
export async function news(session: string, folder = defaultFolder()): Promise<string> {
  if (!session) return "";
  const running = new RunningFile(folder);
  const owner = await running.session();
  const file = join(folder, "told.txt");
  const [told, ...words] = (await readFile(file, "utf8").catch(() => "")).split("\n");
  const before = told === session ? words.join("\n") : "";
  // Without a canvas only the session that knows of an open number has something to hear.
  if (owner !== session && (owner !== undefined || before === "")) return "";
  const open = owner === undefined ? "" : await running.tell(OPEN_NOW, MOST_MS);
  if (open === undefined) return "";
  // How long it has been open is no news.
  const now = open.replace(/ \(for [^)]*\)/g, "");
  if (now === before) return "";
  await writeFile(file, `${session}\n${now}`, { mode: 0o600 });
  return open || NOTHING;
}

if (import.meta.main) {
  try {
    const { session_id, agent_id } = JSON.parse(await Bun.stdin.text());
    const line = agent_id ? "" : await news(String(session_id ?? ""));
    if (line) {
      const about = { hookEventName: "UserPromptSubmit", additionalContext: line };
      console.log(JSON.stringify({ hookSpecificOutput: about }));
    }
  } catch {
    // Then the session just doesn't hear of it.
  }
  process.exit(0);
}
