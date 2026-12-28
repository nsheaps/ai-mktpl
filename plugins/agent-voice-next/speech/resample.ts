const TAPS = 48;

/** Low-pass at 7.4 kHz, for the step over 48 kHz: 24 kHz times two, then every third value. */
const filter = Array.from({ length: TAPS * 2 + 1 }, (_, i) => {
  const x = i - TAPS;
  const cut = 7400 / 48_000;
  const sinc = x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x);
  const window = 0.54 + 0.46 * Math.cos((Math.PI * x) / TAPS);
  return 2 * sinc * window; // times two, because every other value is zero
});

/** 24 kHz to 16 kHz. Without the filter, sharp sounds would come back as whistling. */
export function to16k(pcm: Int16Array): Int16Array {
  const result = new Int16Array(Math.floor((pcm.length * 2) / 3));
  for (let i = 0; i < result.length; i++) {
    const middle = i * 3;
    let sum = 0;
    // Only the values that aren't the zeros put in between.
    for (let at = middle - TAPS + ((middle - TAPS) & 1); at <= middle + TAPS; at += 2)
      sum += (pcm[at / 2] ?? 0) * filter[at - middle + TAPS]!;
    result[i] = Math.max(-32768, Math.min(32767, Math.round(sum)));
  }
  return result;
}
