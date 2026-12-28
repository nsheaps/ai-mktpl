// Whoever guesses the code is in the call. The page only warns: the call may be running with this
// code already, and then the user must get in. The hub is where a new call can be refused.

const LEAST = 12;
const DIFFERENT = 5;
const ROWS = ["abcdefghijklmnopqrstuvwxyz", "0123456789"];

export const cleanCode = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, "");
export const isTooShort = (code: string) => cleanCode(code).length < LEAST;

/** Long enough, but with few different characters, or all of it in order like 123456789012. */
export function isEasyToGuess(code: string): boolean {
  if (isTooShort(code)) return false;
  const clean = cleanCode(code);
  if (new Set(clean).size < DIFFERENT) return true;
  return ROWS.some((row) => {
    const long = row.repeat(Math.ceil(clean.length / row.length) + 1);
    return long.includes(clean) || [...long].reverse().join("").includes(clean);
  });
}
