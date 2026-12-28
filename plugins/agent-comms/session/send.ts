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
/** So long the same text to the same receivers counts as a repeat, after a try without a certain answer. */
const REPEAT_MS = 5 * 60_000;
/** The keys of those tries. Each is used only once, so two equal messages at the same time are both sent. */
let unanswered: { same: string; key: string; at: number }[] = [];
/** So many ids of others with the same name are listed. */
const MAX_OTHERS = 5;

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
  const same = JSON.stringify([[...to].sort(), text, answers]);
  unanswered = unanswered.filter(({ at }) => Date.now() - at < REPEAT_MS);
  const before = unanswered.find((u) => u.same === same);
  unanswered = unanswered.filter((u) => u !== before);
  const key = before?.key ?? randomUUID();
  const frame = { type: "message.send", key, to, text, answers };
  const ok = await request(member, frame, began + TOTAL_MS).catch((e) => {
    unanswered.push({ same, key, at: Date.now() });
    throw e;
  });
  const sessions = await who;
  const results: any[] = Array.isArray(ok.results) ? ok.results : [];
  return to.map((name) => {
    const result = results.find((r) => r?.to === name);
    return outcome(member, name, result, sessions);
  });
}

/** Sends once more if the connection broke, but only to a hub that knows a repeat by its `key`. */
async function request(member: Member, frame: Frame, end: number): Promise<Frame> {
  // Asked now: without a connection it isn't known.
  const knowsRepeats = member.hub.can("message.key");
  for (;;) {
    try {
      return await member.hub.request(frame, Math.min(SEND_MS, end - Date.now()));
    } catch (e) {
      const broken = e instanceof HubError && e.code === "connection-lost";
      while (broken && !member.hub.ready && Date.now() < end - 200) await Bun.sleep(25);
      if (!broken || !member.hub.can("message.key") || Date.now() >= end)
        throw new Error(failed(e, knowsRepeats));
    }
  }
}

function failed(e: unknown, knowsRepeats: boolean): string {
  const code = e instanceof HubError ? e.code : "";
  if (code === "timeout" || code === "connection-lost")
    return `NOT KNOWN WHETHER IT WAS SENT: the background process did not answer. ${
      knowsRepeats
        ? "Send it again unchanged within 5 minutes; it won't arrive twice."
        : "If you send it again, say in the text that it may be a repeat."
    }`;
  return `NOT SENT: ${explain(e)}`;
}

function outcome(member: Member, name: string, r: any, sessions: any[]): string {
  const told = typeof r?.session?.id === "string" ? r.session : undefined;
  const session = told ? sessions.find((s) => s?.id === told.id) : guess(name, sessions);
  const receiver = told ?? session;
  const who = receiver ? label(receiver) : shortName(name);
  if (r?.state === "refused" && r.unsure)
    return `To ${who}: NOT KNOWN whether it arrived, and it is not sent again: ${refusal(r)}`;
  if (r?.state === "refused") return `NOT SENT to ${who}: ${refusal(r)}`;
  if (!["handed-over", "waiting", "stored"].includes(r?.state))
    return `To ${who}: not known whether it was sent.`;
  if (r.state !== "handed-over") member.pending.set(r.message, who);
  return `${safeId(r.message)} to ${who}${namesakes(r.others)}: ${became(member, r, session)}`;
}

/** What became of a message that the hub took. */
function became(member: Member, r: any, session: any): string {
  if (r.state === "handed-over") return "read. That does not mean agreed.";
  if (r.state === "stored")
    return "sent, and it is on the other computer, but not read yet. Don't send it again.";
  if (r.session?.id?.startsWith("other."))
    return "sent, but the other computer can't be reached at the moment. It goes there by itself once it can, within a day. Don't send it again.";
  const away = r.receiver ? r.receiver === "away" : session?.state === "away";
  if (away)
    return "sent, not read. That session is away; the message is kept for a day and you are told if it runs out.";
  // An older hub counts the watcher of agent-voice, which gets no messages.
  if (member.refused)
    return "sent, not read. That session is running, but with this background process no session can receive: it is too old to deliver messages between sessions. The message waits there for a day.";
  const deaf = session?.receives === false ? " It can't receive at the moment." : "";
  return `sent, not read yet. That session is running and gets it by itself.${deaf} Don't send it again.`;
}

/** For a hub that doesn't say who got the message: a name means the session that is here. */
function guess(name: string, sessions: any[]): any {
  const same = sessions.filter((s) => s?.id === name || s?.name === name);
  const here = same.filter((s) => s.state !== "away");
  return same.find((s) => s.id === name) ?? only(here) ?? only(same);
}

/** Half a sentence about others with the receiver's name, so that a wrong receiver is noticed. */
function namesakes(others: unknown): string {
  if (!Array.isArray(others) || others.length === 0) return "";
  const more = others.length > MAX_OTHERS ? ` and ${others.length - MAX_OTHERS} more` : "";
  const ids = others.slice(0, MAX_OTHERS).map(safeId).join(", ");
  return `, not to ${ids}${more} with the same name`;
}

const only = (list: any[]) => (list.length === 1 ? list[0] : undefined);

/** In quotes as a whole: the hub names similar sessions in it, and they chose their names themselves. */
const reason = (text: unknown) => `the background process says ${quote(String(text || "nothing"))}`;

/** An error for the session to read. What came from the hub is quoted, our own words are not. */
export const explain = (e: unknown) =>
  e instanceof HubError && e.frame ? reason(e.message) : (e as Error).message;

function refusal(r: any): string {
  if (r.code !== "limit") return reason(r.text);
  // Rounded up, since a message sent within the same second would be refused again.
  const end = new Date(Math.ceil(Number(r.end) / 1000) * 1000);
  const from = isNaN(end.getTime()) ? "later" : `from ${end.toTimeString().slice(0, 8)} on`;
  return `too many messages. The text was not sent and is not kept; send it again ${from} if it still matters.`;
}
