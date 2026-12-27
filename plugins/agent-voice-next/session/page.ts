/** The address of the page, for somebody who has just been given a new code. */

const WHERE = '`/config`, "Address of the page", or the variable AGENT_VOICE_PAGE';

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

/** Address and code stay apart: in one link, the page's server would get to see the code. */
export function pageLine(value: string | undefined): string {
  const address = value && pageAddress(value);
  if (address)
    return `Tell the user: Open ${address} and type this code. Never make one link of the two, because the page's server would see the code.`;
  const why = value
    ? "The page's address counts as not set: it has to begin with https://, or with http:// at 127.0.0.1 or localhost, and must have no user name or password in it."
    : "The page's address isn't set.";
  return `${why} Tell the user that, and where to set it: ${WHERE}.`;
}
