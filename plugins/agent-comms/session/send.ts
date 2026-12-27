/** Sends a message and says for each receiver what became of it. */
import { randomUUID } from "node:crypto";
import { MAX_TEXT, quote, safeId, shortName } from "./format.ts";
import { HubError, type Frame } from "./hub-client.ts";
import type { Member } from "./member.ts";

/** The hub answers after 2 seconds at the latest, plus its pause between two looks at the clock. */
const SEND_MS = 2400;
/** The session never waits longer than 3 seconds. */
const TOTAL_MS = 2900;
const MAX_RECEIVERS = 50;

export const label = (s: any) => `${shortName(s?.name)} (${safeId(s?.id)})`;

function receivers(to: unknown): string[] {
  const list = [...new Set(Array.isArray(to) ? to : [to])];
  if (!list.length || !list.every((t) => typeof t === "string" && t.trim()))
    throw new Error("NOT SENT: `to` has to be a list of names or ids, as comms_who shows them.");
  if (list.length > MAX_RECEIVERS)
    throw new Error(`NOT SENT: at most ${MAX_RECEIVERS} receivers at once.`);
  return list as string[];
}

function content(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new Error("NOT SENT: `text` is empty.");
  const length = [...text].length;
  if (length > MAX_TEXT)
    throw new Error(
      `NOT SENT: the text has ${length} characters, and ${MAX_TEXT} is the limit for now. Shorten it, or send it in several messages.`,
    );
  return text;
}

export async function send(member: Member, args: any): Promise<string[]> {
  const began = Date.now();
  const to = receivers(args.to);
  const text = content(args.text);
  const { answers } = args;
  if (answers !== undefined && typeof answers !== "string")
    throw new Error('NOT SENT: `answers` has to be the number of a message, such as "m-77".');
  // Whoever answers a message has read it, whether or not the answer gets through.
  if (answers) member.log.write({ ev: "read", message: answers });
  try {
    await member.enter();
  } catch (e) {
    throw new Error(`NOT SENT: ${(e as Error).message}`);
  }
  // Asked at the same time, for the names and for a hub that doesn't say yet who is here.
  const who = member.hub.request({ type: "who" }, SEND_MS).then(
    (ok) => (Array.isArray(ok.sessions) ? ok.sessions : []),
    () => [],
  );
  const frame = { type: "message.send", key: randomUUID(), to, text, answers };
  const ok = await request(member, frame, began + TOTAL_MS);
  const sessions = await who;
  const results: any[] = Array.isArray(ok.results) ? ok.results : [];
  return to.map((name) => {
    const result = results.find((r) => r?.to === name);
    return outcome(member, name, result, sessions);
  });
}

/** Sends once more if the connection broke, but only to a hub that knows a repeat by its `key`. */
async function request(member: Member, frame: Frame, end: number): Promise<Frame> {
  for (;;) {
    try {
      return await member.hub.request(frame, Math.min(SEND_MS, end - Date.now()));
    } catch (e) {
      const broken = e instanceof HubError && e.code === "connection-lost";
      while (broken && !member.hub.ready && Date.now() < end - 200) await Bun.sleep(25);
      if (!broken || !member.hub.can("message.key") || Date.now() >= end)
        throw new Error(failed(e));
    }
  }
}

function failed(e: unknown): string {
  const code = e instanceof HubError ? e.code : "";
  if (code === "timeout" || code === "connection-lost")
    return "NOT KNOWN WHETHER IT WAS SENT: the background process did not answer. If you send it again, say in the text that it may be a repeat.";
  return `NOT SENT: ${explain(e)}`;
}

function outcome(member: Member, name: string, r: any, sessions: any[]): string {
  const same = sessions.filter((s) => s?.id === name || s?.name === name);
  // A name means the session that is here, as in the hub.
  const here = same.filter((s) => s.state !== "away");
  const session = same.find((s) => s.id === name) ?? only(here) ?? only(same);
  const who = session ? label(session) : shortName(name);
  if (r?.state === "refused") return `NOT SENT to ${who}: ${refusal(r)}`;
  const number = safeId(r?.message);
  if (r?.state === "handed-over") return `${number} to ${who}: read. That does not mean agreed.`;
  if (r?.state !== "waiting") return `To ${who}: not known whether it was sent.`;
  member.pending.set(r.message, who);
  const away = r.receiver ? r.receiver === "away" : session?.state === "away";
  if (away)
    return `${number} to ${who}: sent, not read. That session is away; the message is kept for a day and you are told if it runs out.`;
  // An older hub counts the watcher of agent-voice, which gets no messages.
  if (member.refused)
    return `${number} to ${who}: sent, not read. That session is running, but with this background process no session can receive: it is too old to deliver messages between sessions. The message waits there for a day.`;
  const deaf = session?.receives === false ? " It can't receive at the moment." : "";
  return `${number} to ${who}: sent, not read yet. That session is running and gets it by itself.${deaf} Don't send it again.`;
}

const only = (list: any[]) => (list.length === 1 ? list[0] : undefined);

/** In quotes as a whole: the hub names similar sessions in it, and they chose their names themselves. */
const reason = (text: unknown) => `the background process says ${quote(String(text || "nothing"))}`;

/** An error for the session to read. What came from the hub is quoted, our own words are not. */
export const explain = (e: unknown) =>
  e instanceof HubError && e.frame ? reason(e.message) : (e as Error).message;

function refusal(r: any): string {
  if (r.code !== "limit") return reason(r.text);
  const end = new Date(Number(r.end));
  const from = isNaN(end.getTime()) ? "later" : `from ${end.toTimeString().slice(0, 8)} on`;
  return `too many messages. The text was not sent and is not kept; send it again ${from} if it still matters.`;
}
