// Keeps the call going on a phone while the page is out of sight.
//
// By Chrome's source, Android freezes a hidden page after 1 to 5 minutes, also with an open microphone
// and a connection, unless it has made a sound above about -72 dBFS in the last 30 seconds. So it makes
// a very faint one every 20 seconds. It goes through the AudioContext and never through an <audio>
// element, which would stop music and navigation (`sound-try.ts` tries that). Nothing of this has been tried on a phone yet.

/** Whether the switch is on at first. */
export const ON_AT_FIRST = true;
/** So long after the user's last sign. Then a forgotten phone may sleep. */
export const AWAKE_MS = 2 * 60 * 60 * 1000;

export const FAINT_RATE = 8_000;
const EVERY_S = 20;
const SOUND_S = 0.3;
const FADE_S = 0.1;
const HERTZ = 196;
/** Its average loudness while it sounds: 22 dB above what counts. */
const DBFS = -50;

/** 20 seconds: the sound, then silence. */
export function faintSamples(): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(EVERY_S * FAINT_RATE);
  const length = SOUND_S * FAINT_RATE;
  let power = 0;
  for (let i = 0; i < length; i++) {
    const edge = Math.min(1, i / FAINT_RATE / FADE_S, (length - 1 - i) / FAINT_RATE / FADE_S);
    samples[i] =
      Math.sin((Math.PI / 2) * edge) ** 2 * Math.sin((2 * Math.PI * HERTZ * i) / FAINT_RATE);
    power += samples[i]! ** 2 / length;
  }
  const volume = 10 ** (DBFS / 20) / Math.sqrt(power);
  return samples.map((one) => one * volume);
}

/** Repeats by the clock of the sound. A timer of the page could come late or not at all. */
export function keepAwake(context: AudioContext): AudioBufferSourceNode {
  const samples = faintSamples();
  const buffer = new AudioBuffer({ length: samples.length, sampleRate: FAINT_RATE });
  buffer.copyToChannel(samples, 0);
  const source = new AudioBufferSourceNode(context, { buffer, loop: true });
  source.connect(context.destination);
  source.start();
  return source;
}
