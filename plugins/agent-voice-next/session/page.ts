/** The address of the page, for somebody who opens a call. */

const WHERE = '`/config`, "Address of the page", or the variable AGENT_VOICE_PAGE';

/** Where a code comes from that wasn't made for this call. It stays valid, so it's never repeated. */
export type CodeSource = "variable" | "command" | "chat";
const WHICH: Record<CodeSource, string> = {
  variable: "their fixed code, the one from the variable AGENT_VOICE_CODE",
  command: 'their fixed code, the one that the setting "Command for the code" gives',
  chat: "the code that they have named here",
};
type Code = { made?: string; fixed?: CodeSource };

/** What the hub says about the page that it serves itself on this computer. */
export type LocalPage = { address?: unknown; taken?: unknown; text?: unknown; isLate?: boolean };

/** Only https://, or http:// on this computer, and without a name or password: the session repeats it in the chat. */
function pageAddress(value: string): string | undefined {
  const url = URL.parse(value);
  const here = url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  if (!url || !(url.protocol === "https:" || here) || url.username || url.password) return;
  // During a call the page's own address has the code in it, and somebody may have copied that one.
  for (const name of ["code", "name"]) url.searchParams.delete(name);
  url.hash = "";
  return url.href;
}

/** Address and code apart. A new code stands in the line before, a fixed one is only described. */
const apart = (address: string, { fixed }: Code, why: string) =>
  fixed
    ? `Write to the user in the chat, not aloud: Open ${address} and type ${WHICH[fixed]}. Don't repeat or look up that code, and never make one link of the two, because ${why}.`
    : `Write to the user in the chat, not aloud: Open ${address} and type this code. Never make one link of the two, because ${why}.`;

/** One link, but only with a code made for this call: a fixed one would stand in the chat, which is kept on disk. */
function localLine({ address, taken }: LocalPage, code: Code): string | undefined {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/$/.test(String(address))) return;
  const url = URL.parse(String(address));
  if (!url) return;
  const moved = Number.isInteger(taken)
    ? ` Write this too: port ${taken} was taken, so the page has another address this time, and the browser may ask for the microphone again and not know the page's settings.`
    : "";
  if (!code.made)
    return (
      apart(
        `${url.href} on this computer`,
        code,
        "the code would then stand in the chat, which is kept on disk",
      ) + moved
    );
  url.searchParams.set("code", code.made);
  return `Write to the user in the chat, not aloud: Open ${url.href} on this computer. The code is in the link already. Give this link to nobody else.${moved}`;
}

/**
 * Address and code stay apart: in one link, the page's server would get to see the code. Only the
 * page from this computer comes as one link, only if no address is set, and only with a new code.
 */
export function pageLine(value: string | undefined, local?: LocalPage, code: Code = {}): string {
  const own = !value && local && localLine(local, code);
  if (own) return own;
  if (!value && local?.isLate)
    return "The page on this computer hasn't given its address yet. Use call_open once more in a moment: then you get it for the user.";
  if (!value && typeof local?.text === "string")
    return `The page on this computer isn't ready. ${local.text.slice(0, 300)} Write that to the user in the chat, not aloud. Once that is settled, use call_open again: then you get the page's address for them. They can also set the address of another page: ${WHERE}.`;
  const address = value && pageAddress(value);
  if (address) return apart(address, code, "the page's server would see the code");
  const why = value
    ? "The page's address counts as not set: it has to begin with https://, or with http:// at 127.0.0.1 or localhost, and must have no user name or password in it."
    : "The page's address isn't set.";
  return `${why} Write that to the user in the chat, not aloud, and where to set it: ${WHERE}.`;
}
