// The sounds for "message taken", "working" and "needs you", made from sine waves.

export type Signal = "taken" | "working" | "needs-user";

type Stroke = {
  /** The second at which it begins. */
  at: number;
  /** Hertz, level, and how fast it fades per second. */
  waves: [number, number, number][];
  /** Seconds until it is at its loudest. */
  rise: number;
};
type Shape = { strokes: Stroke[]; seconds: number; /** Of 1. */ peak: number };

/** One soft note. */
const note = (at: number, pitch: number, fade: number): Stroke => ({
  at,
  waves: [
    [pitch, 1, fade],
    [pitch * 2, 0.1, fade * 2],
  ],
  rise: 0.01,
});

const SHAPES: Record<Signal, Shape> = {
  taken: { strokes: [note(0, 880, 12)], seconds: 0.35, peak: 0.12 },
  // Low and short, since it comes again and again.
  working: { strokes: [note(0, 294, 45)], seconds: 0.12, peak: 0.06 },
  "needs-user": {
    strokes: [note(0, 698.5, 14), note(0.16, 698.5, 14), note(0.32, 932.3, 8)],
    seconds: 0.75,
    peak: 0.3,
  },
};
const FALL_S = 0.02;

/** The signal as sound, `rate` samples a second. */
export function signalSamples(signal: Signal, rate: number): Float32Array<ArrayBuffer> {
  const { strokes, seconds, peak } = SHAPES[signal];
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const { at, waves, rise } of strokes) {
    for (let i = Math.round(at * rate); i < samples.length; i++) {
      const t = i / rate - at;
      const up = Math.sin((Math.PI / 2) * Math.min(1, t / rise)) ** 2;
      const down = Math.max(0, t - rise);
      for (const [pitch, level, fade] of waves)
        samples[i]! += up * level * Math.exp(-fade * down) * Math.sin(2 * Math.PI * pitch * t);
    }
  }
  const fall = Math.round(FALL_S * rate);
  for (let i = 1; i <= fall; i++) samples[samples.length - i]! *= (i - 1) / fall;
  const loudest = samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  return samples.map((one) => (one * peak) / loudest);
}
