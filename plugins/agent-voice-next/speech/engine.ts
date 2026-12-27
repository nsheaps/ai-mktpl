/** What a recogniser and a voice must offer. Every engine is behind one of these two. */

export type Heard = {
  /** Empty if there were no words. */
  text: string;
  /** How certain the engine is, from 0 to 1, if it tells. The listener decides whether that is enough. */
  certain?: number;
  /** Only words that the engine is known to write over noise. They have to be more certain. */
  invented?: boolean;
  /** Words that never count as said. They are only reported. */
  doubt?: string;
};

export interface Recogniser {
  /** How many recognitions in a row must find a word before it counts while somebody talks. */
  readonly sure: number;
  /** Throws if it can't tell. No words is an answer, not a failure. */
  recognise(pcm: Int16Array): Promise<Heard>;
  close(): Promise<void>;
}

export interface Voice {
  /** `voice` is `<engine>:<name>` or, inside an engine, only the name. 16 kHz comes back. */
  speak(text: string, voice: string, signal: AbortSignal): Promise<Int16Array>;
  close(): Promise<void>;
}

/** This engine can't be used on this Mac as it is set up. Trying again soon doesn't help. */
export class Unusable extends Error {}

/** Something that the setup or the user can still put in its place while this runs. */
export class Missing extends Unusable {}

export const SETUP = "Type /agent-voice-next:setup in Claude Code.";
