const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** 631: six hundred thirty-one. Up to 999,999. */
export function inWords(n: number): string {
  if (n < 20) return SMALL[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${SMALL[n % 10]}` : "");
  const [size, name] = n < 1000 ? [100, "hundred"] : [1000, "thousand"];
  const rest = n % size;
  return `${inWords(Math.floor(n / size))} ${name}${rest ? ` ${inWords(rest)}` : ""}`;
}

const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*$/i;

/**
 * Imogen adds a syllable after a number at the end: "is 631 poor". Of 20 sentences
 * it did in 6 with digits and in none with words. Dates, times and money were fine as they are.
 */
export function endInWords(text: string): string {
  const found = /(^|\s)(\d{1,6})([.!?]*\s*)$/.exec(text);
  if (!found) return text;
  const before = text.slice(0, found.index + found[1]!.length);
  const [digits, end] = [found[2]!, found[3]!];
  const year = /^(1[1-9]|20)\d\d$/.test(digits);
  if (year || MONTH.test(before) || (digits.length > 1 && digits[0] === "0")) return text;
  return before + inWords(Number(digits)) + end;
}
