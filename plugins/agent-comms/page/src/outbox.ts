// Sound that the Mac has not settled yet. It is kept until `audio.done`, so nothing said is lost
// when the connection breaks.

export type SoundFrame = { n: number; at: number; pcm: string; loud: boolean };

const MOST_FRAMES = 6_000; // 10 minutes

export class Outbox {
  private frames: SoundFrame[] = [];
  private next = 0;
  private settled = -1;

  /** `keepAll`: without a connection nothing that waits is dropped. The call limits that time. */
  add(pcm: string, at: number, loud: boolean, keepAll = false): SoundFrame {
    const frame = { n: this.next++, at, pcm, loud };
    this.frames.push(frame);
    if (!keepAll && this.frames.length > MOST_FRAMES) this.frames.shift();
    return frame;
  }

  /** The higher number counts: a hub that was restarted may know less than the page. */
  settle(through: number): void {
    if (!(through > this.settled)) return;
    this.settled = through;
    this.frames = this.frames.filter((frame) => frame.n > through);
  }

  settledBefore(time: number): boolean {
    return this.frames.length === 0 || this.frames[0]!.at >= time;
  }

  get anyLoud(): boolean {
    return this.frames.some((frame) => frame.loud);
  }

  /** When the last loud sound without a result was recorded. */
  get lastLoud(): number {
    return this.frames.findLast((frame) => frame.loud)?.at ?? 0;
  }

  waiting(): readonly SoundFrame[] {
    return this.frames;
  }

  /** Is there sound that may be words and is older than `ms`, but no result for it? */
  unsettledLoud(now: number, ms: number): boolean {
    return this.anyLoud && now - this.lastLoud > ms;
  }

  get last(): number {
    return this.next - 1;
  }

  get done(): number {
    return this.settled;
  }
}
