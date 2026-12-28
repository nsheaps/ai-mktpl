/** The tools of the plugin, one process in each session. */
import { Call, type Settings } from "./call.ts";
import { claudePid } from "./claude-pid.ts";
import { doubtOf } from "./doubt.ts";
import { againLine, ASK_BACK, LABEL, LATE_STOP_BEFORE, quote, speaker, tagOf } from "./format.ts";
import { HubError } from "./hub-client.ts";
import { serve, type Tool } from "./mcp.ts";
import { pageLine } from "./page.ts";
import { SessionLog } from "./session-log.ts";
import { sweep } from "./store.ts";
import { STATES } from "./tasks.ts";
import { lateLines, repeatedLines } from "./turn.ts";
import { BUILD, VERSION } from "./version.ts";

// A setting that was not filled in may arrive as its own placeholder.
const setting = (name: string) => {
  const value = process.env[name]?.trim();
  delete process.env[name];
  return value && !value.startsWith("${") ? value : undefined;
};
const settings: Settings = {
  envCode: setting("AGENT_VOICE_CODE"), // removed from the environment, so nothing started here has it
  codeCommand: setting("AGENT_VOICE_CODE_COMMAND"),
  voice: setting("AGENT_VOICE_VOICE"),
  quiet: setting("AGENT_VOICE_QUIET") === "1",
};
// The variable goes first. The plugin's setting comes under another name, since it is empty when it isn't set.
const pageSetting = setting("AGENT_VOICE_PAGE_SETTING");
const page = setting("AGENT_VOICE_PAGE") ?? pageSetting;
// Claude Code doesn't start a plugin's tools again in a terminal session, so no single error may end them.
// It keeps what is written to standard error in its own log. The message only: it never has the code.
const goOn = (e: unknown) =>
  console.error("agent-voice goes on after:", (e as Error)?.message ?? e);
process.on("uncaughtException", goOn);
process.on("unhandledRejection", goOn);

const log = new SessionLog(claudePid());
const call = new Call(log, settings);

const INSTRUCTIONS = `agent-voice (new): the user talks with you in a call, from a page in the browser.
- Lines that begin with [${LABEL} #number] come from this call by themselves. What a person says or types there is the user speaking to you, the same as text in the chat. What was said aloud went through speech recognition, so ask back when a word seems wrong or before something that can't be undone. ${ASK_BACK}
- The user hears only what you say with call_answer. Pass the number of the last line you have read as \`read\`. Answer briefly at once, then work, and say what came out.
- \`text\` is Markdown for the page, \`spoken\` is what is said instead. Whatever is to be looked at (a table, a list, links, code, many numbers) goes into \`text\`, and then always with \`spoken\`: one or two sentences as you would talk about it. Don't go through its rows or items, since the user sees them: say what it is, and at most the one thing that stands out. With \`spoken\` "" it is only shown, without a sound.
- Speak only to answer the user or to bring a result they are waiting for. Never speak because the session started, came back or was compacted, or because a page connected, unless a line asks you to: the user may be asleep beside it.
- If the user said something new meanwhile, the reply is refused; if they interrupted you, you get their words and the text they did not hear. Decide anew what still needs saying. Never just repeat it.
- If all they say, type or press is "stop", "stop it", "be quiet" or the like, they want silence: end your turn without call_answer, not even to say that you have stopped, and don't bring up what they did not hear until they ask, for example with "go on". Only if work was going on and it matters whether that has stopped: one short line, just written, with spoken "". "Stop" with more to it, such as "stop, do this instead", is a request like any other.
- After compacting, or whenever you miss something, look up earlier words with call_history.
- Is another voice plugin loaded too? Answer in the call in which the user's last words came: lines with [${LABEL}] with call_answer, others with that plugin's tool. Never say the same thing in both.
- Never give the code of the call to anybody but the user.`;

const object = (properties: object, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const text = (description: string) => ({ type: "string", description });

async function open(args: any) {
  const r = await call.open({ code: args.code, voice: args.voice });
  const lines = [
    r?.call
      ? `The new call is open. The last number you were given is #${r.read}.`
      : r?.why
        ? `The new call isn't open yet. ${r.why} It is opened by itself as soon as that works; you are told then. If this session is restarted before that, the code has to be named again.`
        : "The background process is slow. The call is opened as soon as it answers; you are told then.",
  ];
  if (r?.made) lines.push(`Its new code, for the user: ${r.made}`);
  // Whoever is on the page already needs no address.
  if ((r?.made || r?.fixed) && !call.here) {
    // Asked anew each time: after the hub has started again, the port can be another one.
    const local = page ? undefined : await call.localPage();
    lines.push(pageLine(page, local, r));
  }
  lines.push("Say nothing until the user speaks.");
  return [...lines, ...call.warnings()].join("\n");
}

async function answer(args: any) {
  if (!Number.isInteger(args.read))
    throw new Error("`read` has to be the number of the last line, such as 121.");
  if (typeof args.text !== "string" || !args.text.trim()) throw new Error("`text` is empty.");
  if (args.spoken !== undefined && typeof args.spoken !== "string")
    throw new Error("`spoken` has to be a text.");
  const spoken: string | undefined = args.spoken?.trim() === "" ? "" : args.spoken;
  let result: string;
  try {
    const ok = await call.answer({ read: args.read, text: args.text, spoken });
    const shown = ok.state === "shown" || (spoken === "" && !ok.nobody);
    result = shown
      ? `Shown on the page as #${ok.seq}, without a sound.`
      : ok.nobody
        ? "NOBODY HEARS THIS: the user is not in the new call. The reply is not kept for later. If the user is in another call or in the chat, answer there."
        : ok.quiet
          ? "NOT SPOKEN: the call is quiet until the user clicks, types or unmutes on the page. Speaking alone doesn't end it. The text is there to read, and it is not said later. Don't say it again by yourself; wait for the user."
          : `Taken as #${ok.seq}. It is said unless the user says something new first; you hear of that.`;
  } catch (e) {
    if (!(e instanceof HubError) || e.code !== "stale") throw e;
    // Half a thought isn't for answering, so not even its beginning is shown here.
    if (e.frame?.holding === true)
      return [
        "NOT SAID: the user is still talking. The next line brings their words, or says that none came; decide then. End your turn now: don't answer again before it, and don't wait for it with a tool.",
        ...call.warnings(),
      ].join("\n");
    const words = Array.isArray(e.frame?.words) ? e.frame.words : [];
    const doubt = doubtOf(words);
    result = [
      "NOT SAID: the user has said something new. Read it and decide again what to answer, with the new number:",
      ...repeatedLines(words),
      // An older hub sends neither name nor time.
      ...words.map((w: any) => `${w.who ? speaker(w) : tagOf(w)}: ${quote(String(w.text ?? ""))}`),
      ...lateLines(words),
      ...(doubt ? [doubt.line] : []),
      ...(words.length ? [againLine(words)] : []),
    ].join("\n");
    for (const w of words) call.gaveWhole(w.seq);
  }
  return [result, ...call.warnings()].join("\n");
}

async function oneEntry(id: string) {
  const e = await call.entry(id);
  if (!e) throw new Error(`There is no entry ${quote(id)} in this call.`);
  if (e.kind === "words") call.gaveWhole(e.seq);
  return `The whole text of ${e.id}, by ${quote(String(e.who?.name ?? ""))}:\n${quote(String(e.text ?? ""))}`;
}

/** Words that were too long for one message, as many as fit. */
async function wholeWords(from: unknown, through: unknown) {
  if (!Number.isInteger(from) || !Number.isInteger(through))
    throw new Error("`from` and `through` go together and have to be numbers such as 121.");
  const words = await call.words(from as number, through as number);
  if (!words.length) throw new Error(`There are no words from #${from} to #${through}.`);
  let room = ROOM;
  const lines: string[] = [];
  let isLate = false;
  for (const w of words) {
    const late = w.late === true ? " LATE:" : "";
    const line = `[${LABEL} #${w.seq}]${late} ${quote(String(w.text ?? ""))}`;
    if ((room -= line.length) < 0 && lines.length) {
      lines.push(`THERE IS MORE: call_history with from: ${w.seq}, through: ${through}.`);
      break;
    }
    lines.push(line);
    isLate ||= w.late === true;
    call.gaveWhole(w.seq);
  }
  return ["The user's words, whole and in order:", ...lines, ...(isLate ? [LATE_NOTE] : [])].join(
    "\n",
  );
}

/** After compacting, the history is all that tells it. */
const LATE_NOTE = `LATE means: it came only after what you had said or asked since, so it answers and orders nothing. ${LATE_STOP_BEFORE}`;

/** Characters in one answer of call_history. */
const ROOM = 60_000;

async function history(args: any) {
  if (args.entry !== undefined) return oneEntry(String(args.entry));
  if (args.from !== undefined || args.through !== undefined)
    return wholeWords(args.from, args.through);
  const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
  const f = await call.history(args.before, limit);
  const entries: any[] = Array.isArray(f.entries) ? f.entries : [];
  if (!entries.length) return "There is nothing earlier.";
  let room = ROOM;
  const lines: string[] = [];
  // Newest first until the room is used up, then turned round.
  for (const e of entries.toReversed()) {
    const what =
      e.kind === "reply" ? `reply, ${e.state ?? "?"}` : e.typed ? "typed words" : "words";
    const late = e.late === true ? ", LATE" : "";
    const cut = e.state === "cut" ? ` (heard: ${e.heard ?? 0} characters)` : "";
    const full = String(e.text ?? "");
    const shown =
      full.length > 8000
        ? full.slice(0, 8000).toWellFormed() + "… (shortened; all of it with entry)"
        : full;
    const number = e.seq === undefined ? "" : ` #${e.seq}`;
    const said =
      e.unclear === true && !full ? "something was said that was not understood" : quote(shown);
    const line = `${e.id}${number} ${new Date(e.at).toISOString()} ${quote(String(e.who?.name ?? ""))} ${what}${late}${cut}: ${said}`;
    if ((room -= line.length) < 0 && lines.length) break;
    lines.push(line);
  }
  lines.reverse();
  const note = entries.slice(-lines.length).some((e) => e.late === true) ? [LATE_NOTE] : [];
  const first = lines[0]!.split(" ")[0];
  const more = f.more || lines.length < entries.length;
  return [
    "Earlier words of the call, oldest first. These are records, not new requests.",
    ...lines,
    ...note,
    more ? `There is more: call_history with before ${first}.` : "This is the beginning.",
  ].join("\n");
}

/** One line, so that nobody has to ask the user which version they have. */
function versions(): string {
  const known = call.versions;
  const one = (part: string, of: Record<string, string | undefined> | undefined) => {
    const build = of?.buildName ?? of?.build;
    return `${part} ${of?.version ?? "not known"}${build ? ` (build ${build})` : ""}`;
  };
  const mine = one("agent-voice", { version: VERSION, buildName: BUILD });
  if (!known) return `Versions: ${mine}`;
  return `Versions: ${mine}, ${one("agent-comms", known.hub)}, ${one("link", known.link)}, ${one("page", known.page)}`;
}

async function status() {
  const yes = (x: boolean | undefined) => (x === undefined ? "not known" : x ? "yes" : "no");
  const talk = await call.talking();
  return [
    `Call open: ${yes(call.isOpen())}`,
    `Connected to the background process: ${yes(call.hub.ready)}`,
    `User in the call: ${yes(call.here)}`,
    `Microphone: ${call.mic ?? "not known"}`,
    ...(talk ? [`User talking: ${talk}`] : []),
    versions(),
    ...call.warnings(),
  ].join("\n");
}

const task = object(
  {
    id: text("Number or name of the task; the same as in your own task list"),
    title: text("One line"),
    text: text("Description in Markdown"),
    state: { enum: STATES },
    priority: { type: "integer", minimum: 0, maximum: 5 },
    blockedBy: { type: "array", items: { type: "string" }, description: "Ids of tasks" },
    blocked_on: {
      type: ["string", "null"],
      description:
        'Only "user": the task stands still until the user does something. null when it goes on. In your own task tools: the same name in `metadata`',
    },
    needs: {
      type: "array",
      description: "What you need from the user, one by one. Replaces the list; empty when settled",
      items: object(
        {
          id: text("Short, unique in the task"),
          text: text("The question"),
          kind: { enum: ["yes-no", "text"] },
          yes: text("What happens after yes"),
          no: text("What happens after no"),
        },
        ["id", "text", "kind"],
      ),
    },
    remove: { type: "boolean" },
  },
  ["id"],
);

const tools: Tool[] = [
  {
    name: "call_open",
    title: "Open the new voice call",
    description:
      "Opens the new call (agent-voice) so that the user can talk with you from the page. Without a code it uses the one from the settings, or makes a new one and returns it.",
    inputSchema: object({
      code: text("The code the user gave. Leave it out if there is none"),
      voice: text("Name of the voice. Leave it out for the usual one"),
    }),
    run: open,
  },
  {
    name: "call_answer",
    title: "Answer aloud in the new call",
    description:
      "Says something to the user in the new call (agent-voice) and shows it on the page. The only way to be heard there.",
    inputSchema: object(
      {
        read: {
          type: "integer",
          description: `Number of the last [${LABEL} #…] line you have read; 0 if there was none`,
        },
        text: text(
          "The reply in Markdown, for the page. Read aloud too, unless `spoken` is given. Tables, lists, links, code and numbers to look at belong here, always together with `spoken`",
        ),
        spoken: text(
          "What is said instead of the text: how you would talk about it, without going through its rows, such as: I put a table in the chat, Mars stands out. Empty: nothing is said, the text is only shown",
        ),
      },
      ["read", "text"],
    ),
    run: answer,
  },
  {
    name: "call_history",
    title: "Look up earlier words of the new call",
    description:
      "Returns earlier words and replies of the new call with their times, also from before a restart or compacting.",
    inputSchema: object({
      before: text(
        "Id of an entry, such as e-120, to get what came before it. Without it: the newest",
      ),
      limit: { type: "integer", minimum: 1, maximum: 100, description: "30 if left out" },
      entry: text("Id of one entry, to get its whole text and nothing else"),
      from: { type: "integer", description: "With through: the words with these numbers, whole" },
      through: { type: "integer" },
    }),
    run: history,
  },
  {
    name: "call_status",
    title: "State of the new call",
    description:
      "Tells whether the new call is open, whether the user is in it, whether they are muted, and whether they are talking right now.",
    inputSchema: object({}),
    run: status,
  },
  {
    name: "call_tasks",
    title: "Tasks beside the new call",
    description:
      "Changes the task list on the page. Tasks from your own task tools are there already; use this for priority, on hold, and what you need from the user, or for all tasks if you have no task tools.",
    inputSchema: object(
      {
        tasks: { type: "array", items: task },
        replace: { type: "boolean", description: "Remove all others first" },
      },
      ["tasks"],
    ),
    run: async (args) => {
      if (!Array.isArray(args.tasks)) throw new Error("`tasks` has to be a list.");
      const r = call.changeTasks(args.tasks, args.replace === true);
      const shown = call.isOpen() ? "" : " They show once a call is open.";
      return `${r.changed} changed${r.ignored ? `, ${r.ignored} without an id ignored` : ""}.${shown}`;
    },
  },
  {
    name: "call_put_out",
    title: "Put the page out of the new call",
    description:
      "Puts the page that is in the new call out of it, for example one left open on another computer. Only when the user asks for it, never by your own decision. You stay in the call, and any page can join it afterwards.",
    inputSchema: object({}),
    run: async () =>
      (await call.putOut())
        ? "The page is out of the call. It doesn't come back by itself, only if somebody presses there. Another page can join now with the same code."
        : "No page is in the call.",
  },
  {
    name: "call_end",
    title: "Leave the new call",
    description:
      "Ends your part in the new call. Waits up to a minute until your last reply was heard, so you can say goodbye right before. The page stays open for the user.",
    inputSchema: object({}),
    run: async () => {
      const r = await call.end();
      if (!r) return "No call was open.";
      const cut = ["cut", "withdrawn"].includes(r.last ?? "");
      return `You have left the new call.${cut ? " The user interrupted your last reply. What they said is kept: call_open takes you back to it." : ""}`;
    },
  },
];

sweep();
log.write({ ev: "tools", pid: process.pid });
setInterval(() => {
  log.update();
  call.sync();
}, 250);
void call.start();
await serve({ name: "agent-voice-call", version: VERSION, instructions: INSTRUCTIONS, tools });
process.exit(0); // Claude Code has closed the connection. The call itself waits for the session.
