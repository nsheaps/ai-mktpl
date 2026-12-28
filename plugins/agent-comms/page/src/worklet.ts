// Runs in the browser's sound thread, so it goes on at the right speed in a background tab.

declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const RATE = 16_000;
const FRAME = 1_600;

const loudness = (samples: Float32Array, length = samples.length) => {
  let sum = 0;
  for (let i = 0; i < length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / Math.max(1, length));
};

const sum = (values: number[]) => values.reduce((all, one) => all + one, 0);

/** Microphone to frames of 100 ms at 16 kHz. Sends only while it is open. */
class Microphone extends AudioWorkletProcessor {
  private open = false;
  private frame = new Float32Array(FRAME);
  private filled = 0;
  private sum = 0;
  private count = 0;
  private position = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (this.open && !data.open) this.flush();
      this.open = data.open;
      this.port.postMessage({ open: this.open });
    };
  }

  private flush() {
    if (this.filled > 0) {
      const samples = new Int16Array(this.filled);
      for (let i = 0; i < this.filled; i++) {
        samples[i] = Math.max(-1, Math.min(1, this.frame[i]!)) * 32_767;
      }
      this.port.postMessage({ samples, level: loudness(this.frame, this.filled) }, [
        samples.buffer,
      ]);
    }
    this.filled = this.sum = this.count = this.position = 0;
  }

  process(inputs: Float32Array[][]) {
    const input = inputs[0]?.[0];
    if (!input || !this.open) return true;
    for (const sample of input) {
      // The mean of the samples that fall into one step; the filter before has removed high tones.
      this.sum += sample;
      this.count++;
      this.position += RATE / sampleRate;
      if (this.position < 1) continue;
      this.position -= 1;
      this.frame[this.filled++] = this.sum / this.count;
      this.sum = this.count = 0;
      if (this.filled === FRAME) {
        const rest = this.position;
        this.flush();
        this.position = rest;
      }
    }
    return true;
  }
}

type Reply = { entry: string; pieces: Float32Array[]; complete: boolean; played: number };

/** Plays the replies one after the other, and says how much has come out. */
class Speaker extends AudioWorkletProcessor {
  private queue: Reply[] = [];
  private at = 0; // position in the first piece, in samples at 16 kHz
  private last = 0;
  private paused = false;
  private level = 1;
  private target = 1;
  private step = 0;
  private sinceReport = 0;
  /** Of what goes out: the last half second, and the one before. */
  private energy = [0, 0];
  private counted = [0, 0];
  private sinceLevel = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data.type === "play") this.add(data);
      else if (data.type === "level") {
        this.target = data.level;
        this.step = (data.level - this.level) / Math.max(1, (data.ms / 1000) * sampleRate);
      } else if (data.type === "stop") this.stop(data.entry);
      else if (data.type === "pause") this.paused = data.on;
    };
  }

  /** `from`: the reply goes on at this millisecond, after a lost connection. */
  private add(data: { entry: string; samples?: Float32Array; last?: boolean; from?: number }) {
    let reply = this.queue.find((one) => one.entry === data.entry);
    if (!reply && this.queue.length === 0) this.begin();
    if (!reply)
      this.queue.push(
        (reply = {
          entry: data.entry,
          pieces: [],
          complete: false,
          played: ((data.from ?? 0) * RATE) / 1000,
        }),
      );
    if (data.samples?.length) reply.pieces.push(data.samples);
    if (data.last) reply.complete = true;
  }

  private stop(entry?: string) {
    const playing = this.queue[0];
    for (const reply of this.queue) if (!entry || reply.entry === entry) this.report(reply, true);
    this.queue = entry ? this.queue.filter((reply) => reply.entry !== entry) : [];
    if (this.queue[0] !== playing) this.begin();
  }

  /** The volume belongs to one reply; the next one starts at full volume, whenever it comes. */
  private begin() {
    this.at = this.last = this.step = this.sinceReport = 0;
    this.energy = [0, 0];
    this.counted = [0, 0];
    this.level = this.target = 1;
  }

  private report(reply: Reply, end = false) {
    this.port.postMessage({
      entry: reply.entry,
      ms: Math.round((reply.played / RATE) * 1000),
      volume: this.target,
      loudness: Math.sqrt(sum(this.energy) / Math.max(1, sum(this.counted))),
      end,
    });
  }

  private nextSample(): number {
    for (;;) {
      const reply = this.queue[0];
      if (!reply) return 0;
      const piece = reply.pieces[0];
      if (!piece) {
        if (!reply.complete) return 0; // More is on its way.
        this.report(reply, true);
        this.queue.shift();
        this.begin();
        continue;
      }
      const index = Math.floor(this.at);
      if (index >= piece.length) {
        this.last = piece[piece.length - 1]!;
        this.at -= piece.length;
        reply.pieces.shift();
        continue;
      }
      const before = index > 0 ? piece[index - 1]! : this.last;
      const sample = before + (piece[index]! - before) * (this.at - index);
      this.at += RATE / sampleRate;
      reply.played += RATE / sampleRate;
      return sample;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    const output = outputs[0]![0]!;
    for (let i = 0; i < output.length; i++) {
      output[i] = this.paused ? 0 : this.nextSample() * this.level;
      if (this.step !== 0) {
        this.level += this.step;
        if (this.step > 0 ? this.level >= this.target : this.level <= this.target) {
          this.level = this.target;
          this.step = 0;
        }
      }
    }
    const reply = this.paused ? undefined : this.queue[0];
    if (reply) {
      for (const sample of output) this.energy[0]! += sample * sample;
      this.counted[0]! += output.length;
    }
    this.sinceReport += output.length;
    if (reply && this.sinceReport >= sampleRate / 2) {
      this.sinceReport = 0;
      this.report(reply);
      this.energy = [0, this.energy[0]!];
      this.counted = [0, this.counted[0]!];
    }
    this.sinceLevel += output.length;
    if (this.sinceLevel >= sampleRate / 20) {
      this.sinceLevel = 0;
      this.port.postMessage({ level: loudness(output) });
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
registerProcessor("speaker", Speaker);
