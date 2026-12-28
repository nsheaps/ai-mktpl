// Which addresses may be shown. A refusal never repeats the address: it may hold a code.
import { Plain } from "./plain.ts";

const ANYWHERE =
  /token|secret|passw|credential|signature|session|invite|(api|pass|auth|access|join|room|meeting|login)-?_?(code|key)/i;
const AS_A_WORD = new Set(
  "access auth authorization code jwt key otp pass pin pwd sid sig ticket".split(" "),
);

function namesAKey(name: string): boolean {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return ANYWHERE.test(name) || words.split(/[^a-z]+/).some((word) => AS_A_WORD.has(word));
}

/** Long, without spaces, letters and digits mixed: more likely a key than a word. */
function looksLikeAKey(value: string): boolean {
  return /^[\w.~+/=-]{20,}$/.test(value) && /\d/.test(value) && /[a-z]/i.test(value);
}

/** Takes off every layer of %-encoding. */
function decoded(text: string): string {
  for (let layer = 0; layer < 5; layer++) {
    try {
      const next = decodeURIComponent(text);
      if (next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  return text;
}

/** Also looks into addresses that are packed into a value, such as `?next=…`. */
function holdsAKey(url: URL, depth = 0): boolean {
  if (url.username || url.password) return true;
  if (url.hash.length > 1) return true; // An older form of the call's link has its code there.
  return [...url.searchParams].some(([name, packed]) => {
    const value = decoded(packed);
    if (namesAKey(decoded(name)) || looksLikeAKey(name) || looksLikeAKey(value)) return true;
    if (!/[?#=]/.test(value) || !URL.canParse(value, url.href)) return false;
    return depth > 3 || holdsAKey(new URL(value, url.href), depth + 1);
  });
}

/** Checks everything but the path: a key in there can't be told from a name. */
export function checkAddress(text: string): URL {
  if (!URL.canParse(text)) throw new Plain("This is neither a picture file nor an address.", 2);
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Plain("Only http and https addresses can be shown.", 2);
  if (holdsAKey(url))
    throw new Plain(
      'The address has, or may have, a code, key or sign-in in it, so it isn\'t shown. Anything behind a "#" counts as one.',
      2,
    );
  return url;
}
