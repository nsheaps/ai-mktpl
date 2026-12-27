// Microphone and loudspeaker. Uses only getUserMedia and AudioContext, so a test can put its own
// sound in and record what comes out, on the unchanged page.

import { isPhone, named, wantedMicrophone } from "./devices.ts";
import { onTap } from "./dom.ts";
import { type Doubt, type Moment, Watch } from "./doubt.ts";
import { fromBase64 } from "./frames.ts";
import { loadDevices, saveDevices } from "./storage.ts";
import { keepAwake } from "./keep-awake.ts";
import { type Signal, signalSamples } from "./signal-sounds.ts";
import { hasPressed, RELEASE_AT_FIRST } from "./release.ts";
import { MediaFile, runsAlong, type Try } from "./sound-try.ts";
import { type Fate, ToneQueue } from "./tone-queue.ts";
import { msOf, play, playSamples, type Tone } from "./tones.ts";
import { VERSION } from "./version.ts";

export type SoundEvents = {
  /** 100 ms of the user's voice. */
  frame(samples: Int16Array, level: number): void;
  /** The microphone was closed; every frame before has been given. */
  closed(): void;
  /** `stopped`: not played to its end. */
  played(entry: string, ms: number, end: boolean, doubts: Doubt[], stopped: boolean): void;
  /** Loudness of the reply that is playing. */
  replyLevel(level: number): void;
  /** Something about microphone or loudspeaker is different: look at the fields. */
  changed(): void;
};

/** From `refused` on, it doesn't open: `refused` by the user or the browser, `blocked` by the
 *  system, `busy` most often by another program; `unable` is a browser that has none to offer. */
export type MicrophoneState =
  "off" | "asking" | "on" | "stopped" | "refused" | "blocked" | "busy" | "none" | "unable";

function reason({ name, message }: Error): MicrophoneState {
  // Chrome says "Permission denied by system". Other browsers don't tell the two apart.
  if (name === "NotAllowedError") return /system/i.test(message) ? "blocked" : "refused";
  if (!navigator.mediaDevices) return "unable";
  // Only these say that there is none. Anything else may pass, so asking again can help.
  return name === "NotFoundError" || name === "OverconstrainedError" ? "none" : "busy";
}

/** Several messages about devices come at once when one is connected. */
const DEVICES_MS = 300;
/** So long the page waits for the sound after the microphone has opened, and at most for the
 *  microphone, before it asks for a press. */
const SETTLE_MS = 1_000;
const ASKING_MS = 5_000;
const RESTART_MS = 1_000;

/** So long the sound thread may take to give its last sound before the microphone is closed anyway. */
const CLOSE_MS = 300;

/** Only where the browser has it: `setSinkId` chooses the output. */
type WithOutput = AudioContext & { setSinkId?(id: string): Promise<void> };

export class Sound {
  microphone: MicrophoneState = "off";
  private context?: AudioContext;
  private ready?: Promise<void>;
  private micNode?: AudioWorkletNode;
  private speaker?: AudioWorkletNode;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private filter?: BiquadFilterNode;
  private open = false;
  /** Open because the button is held. */
  private held = false;
  /** The user has chosen that nothing is heard. Closed for another reason, such as a lost connection,
   *  it stays: out of sight it might not open again. */
  private mayClose = false;
  private label = "";
  /** On a phone or tablet, or on battery, it is closed whenever the user can't be heard, or only while they write. */
  private always = RELEASE_AT_FIRST;
  private writing = false;
  private onBattery = false;
  private chat = false;
  private asked = 0;
  devices: MediaDeviceInfo[] = [];
  readonly chosen = loadDevices();
  /** The microphone that was asked for; nothing is the standard one. */
  private device?: string;
  /** They didn't open, so they aren't tried again until something changes. */
  private readonly failed = new Set<string>();
  /** The sound was on in this call, so if it is off now, the device has stopped it. */
  hasPlayed = false;
  private later?: ReturnType<typeof setTimeout>;
  private restarting = false;
  /** The microphone is opening or has just opened, and may bring the sound along. */
  private settling?: ReturnType<typeof setTimeout>;
  private playing = new Map<string, { next: number; early: Map<number, PlayFrame> }>();
  private stopped = new Set<string>();
  private early: object[] = [];
  private paused = false;
  private tones = new ToneQueue({
    ready: () => this.context?.state === "running" && !this.starting,
    // Who comes and goes is never told over the user. That the connection is lost can't wait: they
    // would talk on to nobody.
    covers: (tone) =>
      (this.isPlaying && !this.paused) ||
      (this.userTalks && (tone === "comes" || tone === "leaves")),
    play: (tone) => play(this.context!, tone),
    tell: (tone, fate) => this.onTone(tone, fate),
  });
  /** For the debug window. */
  onTone: (tone: Tone, fate: Fate | "before a reload") => void = () => {};
  /** The page is about to reload: a reply that stops now was not heard to its end. */
  leaving = false;
  /** The output begins once more on a phone; a tone would be cut. */
  private starting = false;
  private userTalks = false;
  private faint?: AudioBufferSourceNode;
  /** The player's own word, for the debug window. */
  private volume = 1;
  /** Of the reply as the browser gets it, over the last second. */
  private loudness?: number;
  /** The replies that have begun. */
  private watched = new Map<string, Watch>();
  /** Chosen under Debug. Kept nowhere, so a reload ends it. */
  trying: Try = "none";
  private file = new MediaFile(() => this.fileChanged());
  private awake = false;

  constructor(private events: SoundEvents) {
    // Any press or key counts for the browser, not only the one on the large button.
    const wake = () => {
      this.wake();
      this.rest(); // The first press may have been missing for it.
    };
    for (const press of ["click", "keydown"]) document.addEventListener(press, wake, true);
    // Out of sight and back can happen between two reports of the player.
    document.addEventListener("visibilitychange", () => {
      for (const entry of this.playing.keys()) this.watched.get(entry)?.look(this.moment());
    });
    onTap(wake);
    navigator.mediaDevices?.addEventListener("devicechange", () => {
      if (["stopped", "none", "busy"].includes(this.microphone)) return void this.askMicrophone();
      clearTimeout(this.later);
      this.later = setTimeout(() => void this.devicesChanged(), DEVICES_MS);
    });
  }

  /** Call this in the press of a button, or the browser may keep the sound off. */
  async start(): Promise<void> {
    this.context ??= this.makeContext();
    if (this.chat) this.rest();
    else {
      void this.context.resume().catch(() => {});
      this.runFile();
      if (this.microphone !== "on" && this.microphone !== "asking") void this.askMicrophone();
    }
    await this.ready;
  }

  /** Chat only: nothing is played, and the microphone exists only while the button is held, so that
   *  the keyboard's own dictation can have it. Call this in a press, for the way back. */
  setChat(on: boolean): void {
    this.chat = on;
    if (on) {
      this.file.stop();
      this.tones.clear();
      this.keepAwake(false);
    } else if (this.context) void this.start().catch(() => {});
  }

  /** What the browser really does to the microphone's sound. */
  get treatment(): MediaTrackSettings | undefined {
    return this.stream?.getAudioTracks()[0]?.getSettings();
  }

  /** Also without a press: a phone can stop the sound while the page is out of sight. If the browser
   *  refuses, the button stays and the next press counts. */
  wake(): void {
    if (this.chat) return void (this.open && this.context?.resume().catch(() => {}));
    if (this.silent) void this.context?.resume().catch(() => {});
    this.runFile();
  }

  /** Call this in a press, too. */
  tryOut(one: Try): void {
    const before = this.trying;
    this.trying = one;
    if (runsAlong(one)) this.runFile();
    else this.file.stop();
    this.fileChanged();
    if (!this.context || !["on", "asking"].includes(this.microphone)) return;
    const wasRaw = before === "raw";
    if (wasRaw !== (one === "raw")) void this.askMicrophone();
    else this.lookRelease();
  }

  setRelease(always: boolean): void {
    this.always = always;
    this.lookRelease();
  }

  setWriting(writing: boolean): void {
    if (this.writing === writing) return;
    this.writing = writing;
    this.lookRelease();
  }

  /** Of a computer. While the button is held nothing changes. */
  setBattery(onBattery: boolean): void {
    this.onBattery = onBattery;
    this.lookRelease();
  }

  private get releases(): boolean {
    if (this.trying === "media-release") return true;
    return isPhone() ? this.always || this.writing : this.always && this.onBattery;
  }

  /** It may open, and is closed until the user can be heard. */
  get isReleased(): boolean {
    return !this.stream && (this.chat || (this.microphone === "on" && this.releases));
  }

  /** The button is held, and the microphone still has to open. */
  get mustOpen(): boolean {
    return !this.stream && (this.chat || this.releases);
  }

  private lookRelease(): void {
    if (!this.context || this.chat) return;
    if (this.releases && this.mayClose) this.rest();
    else if (!this.stream && this.microphone === "on") void this.askMicrophone();
  }

  private runFile(): void {
    if (this.context && !this.chat && runsAlong(this.trying)) this.file.run();
  }

  private fileChanged(): void {
    this.keepAwake(this.awake);
    this.events.changed();
  }

  /** A microphone that lets nothing through is closed for good: with chat only, and on a phone. */
  private rest(): void {
    if (this.open) return;
    if (this.chat) {
      this.asked++; // One that is still opening is closed as soon as it comes.
      this.release();
      // Why it didn't open stays to be read.
      if (["asking", "on", "stopped"].includes(this.microphone)) this.setMicrophone("off");
      return void this.context?.suspend().catch(() => {});
    }
    if (this.microphone !== "on" || !this.stream) return;
    if (!this.mayClose || !this.releases || !hasPressed()) return;
    this.release();
    void this.restartOutput();
  }

  private release(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.source?.disconnect();
    this.stream = this.source = undefined;
  }

  /** The page is in front again. In the background a microphone may not have opened. */
  inFront(): void {
    this.wake();
    if (this.context && ["stopped", "none", "busy"].includes(this.microphone))
      void this.askMicrophone();
  }

  /** It doesn't open, and asking again after a press can help. If there is none, the page asks by
   *  itself as soon as one is connected. */
  get canAskAgain(): boolean {
    // With chat only, holding the button asks.
    return !this.chat && ["refused", "blocked", "busy"].includes(this.microphone);
  }

  /** The browser wants a press before it plays anything. */
  get silent(): boolean {
    if (this.chat || this.restarting) return false;
    return this.context !== undefined && this.context.state !== "running";
  }

  /** The output starts again just now, or is about to. Meanwhile nothing is recorded either. */
  get isRestarting(): boolean {
    return this.restarting || (this.starting && !this.held);
  }

  /** Whether to ask for that press. After a reload the microphone may be enough. */
  get wantsPress(): boolean {
    return this.silent && !this.settling;
  }

  private makeContext(): AudioContext {
    const context = new AudioContext({ latencyHint: "interactive" });
    context.onstatechange = () => {
      this.hasPlayed ||= context.state === "running";
      this.tones.look();
      this.events.changed();
    };
    if (this.chosen.speaker) void this.useSpeaker(context, this.chosen.speaker);
    this.ready = context.audioWorklet.addModule(`worklet.js?v=${VERSION}`).then(() => {
      if (this.context !== context) return;
      this.speaker = new AudioWorkletNode(context, "speaker", {
        numberOfInputs: 0,
        outputChannelCount: [1],
      });
      const smooth = new BiquadFilterNode(context, { type: "lowpass", frequency: 7_500 });
      this.speaker.connect(smooth).connect(context.destination);
      this.speaker.port.onmessage = ({ data }) => this.fromSpeaker(data);
      for (const message of this.early.splice(0)) this.toSpeaker(message);

      this.micNode = new AudioWorkletNode(context, "microphone", { numberOfOutputs: 0 });
      this.filter = new BiquadFilterNode(context, { type: "lowpass", frequency: 7_000 });
      this.filter.connect(this.micNode);
      this.micNode.port.onmessage = ({ data }) => {
        if (data.samples) this.events.frame(data.samples, data.level);
        else if (data.open === false) {
          this.events.closed();
          this.rest();
        }
      };
      this.micNode.port.postMessage({ open: this.open });
      this.connectMicrophone();
    });
    this.ready = this.ready.catch((error) => {
      if (this.context === context) throw error; // After hanging up it doesn't matter.
    });
    return context;
  }

  private async askMicrophone(): Promise<void> {
    if (this.chat && !this.open) return;
    const mine = ++this.asked;
    const before = this.device;
    this.starting = false;
    this.setMicrophone("asking");
    await this.look();
    if (mine !== this.asked) return;
    // First the old one is closed: a phone may not have two open at once.
    const old = this.stream;
    this.stream = undefined;
    old?.getTracks().forEach((track) => track.stop());
    let problem: unknown;
    const processed = this.trying !== "raw";
    // If the one that is wanted doesn't open, the one from before does, or else the standard one.
    for (const device of new Set([this.wanted, before, undefined])) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            // Without it Android doesn't treat the sound as a call.
            echoCancellation: processed,
            noiseSuppression: processed,
            autoGainControl: processed,
            ...(device ? { deviceId: { exact: device } } : {}),
          },
        });
        if (mine !== this.asked) return stream.getTracks().forEach((track) => track.stop());
        this.device = device;
        return await this.useMicrophone(stream, mine);
      } catch (error) {
        if (mine !== this.asked) return;
        problem = error;
        if (device) this.failed.add(device);
        if ((error as Error).name === "NotAllowedError") break; // It counts for all of them.
      }
    }
    this.device = undefined;
    this.setMicrophone(reason(problem as Error));
  }

  private async useMicrophone(stream: MediaStream, mine: number): Promise<void> {
    this.stream = stream;
    const track = stream.getAudioTracks()[0]!;
    this.label = track.label;
    track.onended = () => this.stream === stream && this.microphoneGone();
    track.onmute = () => this.stream === stream && this.setMicrophone("stopped");
    track.onunmute = () => {
      if (this.stream !== stream) return;
      this.setMicrophone("on");
      this.rest(); // The button may have been let go meanwhile.
    };
    this.connectMicrophone();
    this.starting = isPhone() && !this.chat;
    this.setMicrophone("on");
    // Chrome also allows sound without a press while the page has a microphone open, after a reload
    // for example. It doesn't start by itself what it has held back before.
    this.wake();
    // Before the permission the devices have no names, so only now a headset can be seen.
    await this.look();
    if (mine !== this.asked) return;
    if (this.stream !== stream) return void (this.starting = false); // The button is up again.
    if (this.wanted && this.wanted !== this.device) return this.askMicrophone();
    this.events.changed();
    if (this.chat) return this.rest(); // Nothing is played, and a new start would cut the first word.
    // It would cut the first word, and what plays stops for the user anyway. The output starts again
    // when the button is let go.
    if (!(this.releases && this.open && this.held)) await this.restartOutput();
    this.starting = false;
    this.events.changed();
    this.tones.look();
    if (mine === this.asked) this.rest(); // The button may be up again.
  }

  // Which device

  private get wanted(): string | undefined {
    const usable = this.devices.filter((one) => !this.failed.has(one.deviceId));
    return wantedMicrophone(usable, this.chosen.microphone, isPhone());
  }

  /** What there is. Without the permission the names are empty. */
  async look(): Promise<void> {
    this.devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    // One that didn't open is tried again once it has been away. Trying it can itself count as a
    // change of devices, so if every change were enough, it could go round for ever.
    for (const id of this.failed)
      if (!this.devices.some((one) => one.deviceId === id)) this.failed.delete(id);
  }

  private async devicesChanged(): Promise<void> {
    const before = this.devices.map((one) => one.deviceId);
    await this.look();
    this.events.changed();
    const { speaker } = this.chosen;
    if (this.context && speaker)
      void this.useSpeaker(
        this.context,
        this.speakers.some((one) => one.deviceId === speaker) ? speaker : "",
      );
    if (this.microphone !== "on" || !this.stream) return;
    // On a phone the standard one may be another device now, which the browser only takes when asked.
    const isNew = named(this.devices, "audioinput").some((one) => !before.includes(one.deviceId));
    if (this.wanted !== this.device || (isPhone() && !this.device && isNew))
      await this.askMicrophone();
  }

  get microphones(): MediaDeviceInfo[] {
    return named(this.devices, "audioinput");
  }

  /** Empty where the browser doesn't let the page choose. */
  get speakers(): MediaDeviceInfo[] {
    return this.canChooseSpeaker ? named(this.devices, "audiooutput") : [];
  }

  get canChooseSpeaker(): boolean {
    return typeof AudioContext === "function" && "setSinkId" in AudioContext.prototype;
  }

  get microphoneName(): string {
    return this.microphone === "on" ? this.label : "";
  }

  /** Empty for the standard one. */
  get speakerName(): string {
    const id = (this.context as { sinkId?: unknown } | undefined)?.sinkId;
    return this.speakers.find((one) => one.deviceId === id)?.label ?? "";
  }

  /** The user's choice; an empty id lets the page decide again. The call goes on meanwhile. */
  chooseMicrophone(id: string): void {
    this.chosen.microphone = id || undefined;
    this.failed.clear();
    saveDevices(this.chosen);
    if (this.context) void this.askMicrophone();
  }

  chooseSpeaker(id: string): void {
    this.chosen.speaker = id || undefined;
    saveDevices(this.chosen);
    if (this.context) void this.useSpeaker(this.context, id);
  }

  /** If it can't be used, the sound stays where it is. */
  private async useSpeaker(context: WithOutput, id: string): Promise<void> {
    await context.setSinkId?.(id).catch(() => {});
    this.events.changed();
  }

  /** Chrome on Android decides when the output starts whether it is a call or music, and only a call
   *  goes to a headset whose microphone is on. The page's output starts first, in the press of the
   *  button, so it starts once more after the microphone. A reply waits meanwhile and goes on.
   *
   *  An assumption, not proven: that a suspended and resumed context gets a new output there, and that
   *  the sound then moves to the headset. Only a real phone can show it. */
  private async restartOutput(): Promise<void> {
    const { context } = this;
    if (!context || !isPhone() || !this.canChooseSpeaker) return; // Not Safari: it may want a press.
    await context.resume().catch(() => {});
    if (this.context !== context) return;
    this.restarting = true;
    // If the browser wants a press after all, the button for it must not stay away.
    const late = new Promise((done) => setTimeout(done, RESTART_MS));
    await Promise.race([context.suspend().catch(() => {}), late]);
    if (this.context === context) await Promise.race([context.resume().catch(() => {}), late]);
    this.restarting = false;
    this.events.changed();
    if (this.chat) this.rest(); // Changed meanwhile, and it runs again.
  }

  /** The headset is unplugged, for example: the call goes on with the next microphone. */
  private microphoneGone(): void {
    this.setMicrophone("stopped");
    // Half a second, because the browser may not have the next one ready at once.
    setTimeout(() => this.microphone === "stopped" && void this.askMicrophone(), 500);
  }

  private connectMicrophone(): void {
    if (!this.stream || !this.filter || !this.context) return;
    this.source?.disconnect();
    this.source = this.context.createMediaStreamSource(this.stream);
    this.source.connect(this.filter);
    this.gate();
  }

  private settle(ms: number): void {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => {
      this.settling = undefined;
      this.events.changed();
    }, ms);
  }

  private setMicrophone(state: MicrophoneState): void {
    if (state === "asking") this.settle(ASKING_MS);
    else if (this.microphone === "asking") this.settle(SETTLE_MS);
    this.microphone = state;
    this.events.changed();
  }

  /** Lets sound through or not. While it is closed, nothing of it leaves the sound thread. */
  setOpen(open: boolean, held = false, mayClose = true): void {
    this.open = open;
    this.held = held;
    this.mayClose = mayClose;
    this.gate();
    this.micNode?.port.postMessage({ open });
    if (this.chat) this.wake();
    // The sound thread says when it has given everything. If it can't, it is closed all the same.
    if (!open) setTimeout(() => this.rest(), CLOSE_MS);
    if ((!open && mayClose) || !this.context || this.stream) return;
    // One that didn't open, because the keyboard had it for example, is tried again at each press.
    const again = held && this.mustOpen && this.microphone !== "asking";
    if (this.microphone === "on" || again) void this.askMicrophone();
  }

  private gate(): void {
    this.stream?.getAudioTracks().forEach((track) => (track.enabled = this.open));
  }

  /** A reply can come before the sound thread is ready; it waits, or its beginning would be lost. */
  private toSpeaker(message: object): void {
    if (this.speaker) this.speaker.port.postMessage(message);
    else this.early.push(message);
  }

  play(frame: PlayFrame): void {
    if (frame.from !== undefined) this.goOn(frame);
    if (this.stopped.has(frame.entry)) return;
    let reply = this.playing.get(frame.entry);
    if (!reply) this.playing.set(frame.entry, (reply = { next: 0, early: new Map() }));
    if (frame.n < reply.next) return;
    reply.early.set(frame.n, frame);
    for (let one; (one = reply.early.get(reply.next)); reply.next++) {
      reply.early.delete(reply.next);
      const samples = one.pcm ? fromBase64(one.pcm) : undefined;
      this.toSpeaker({ type: "play", entry: one.entry, samples, last: one.last, from: one.from });
    }
  }

  /** The loss of the connection has stopped it. Now it comes again, from a little earlier. */
  private goOn({ entry, n }: PlayFrame): void {
    this.stopped.delete(entry);
    this.watched.get(entry)?.goOn(this.moment());
    this.playing.set(entry, { next: n, early: new Map() });
  }

  level(level: number, ms: number): void {
    this.toSpeaker({ type: "level", level, ms });
  }

  /** Holds the reply where it is, and goes on from there. */
  pause(on: boolean): void {
    this.paused = on;
    this.toSpeaker({ type: "pause", on });
  }

  /** Without an entry: everything. What was stopped is never played again. */
  stop(entry?: string): void {
    for (const id of entry ? [entry] : this.playing.keys()) {
      this.stopped.add(id);
      this.playing.delete(id);
    }
    this.toSpeaker({ type: "stop", entry });
    this.tones.look();
  }

  /** Beside the replies: it is no part of them, and `isPlaying` and their loudness stay as they are. */
  tone(tone: Tone): void {
    if (this.context) this.tones.add(tone);
  }

  /** The last tone before the page reloads by itself. It never waits for one that can't be heard. */
  async farewell(): Promise<void> {
    this.leaving = true;
    this.tones.clear();
    this.stop();
    if (this.context?.state !== "running") return;
    play(this.context, "leaves");
    this.onTone("leaves", "before a reload");
    await new Promise((done) => setTimeout(done, msOf("leaves") + 50));
  }

  /** The night begins: nothing more is heard, also not what waits. */
  hush(): void {
    this.tones.clear();
    this.stop();
  }

  /** Whether the user is talking just now. */
  set talking(on: boolean) {
    this.userTalks = on;
    this.tones.look();
  }

  /** At once: each says something about this moment only. Muting has the tones for coming and
   *  leaving. */
  signal(signal: Signal | "muted" | "unmuted"): void {
    const { context } = this;
    if (!context) return;
    if (signal === "muted") play(context, "leaves");
    else if (signal === "unmuted") play(context, "comes");
    else playSamples(context, signalSamples(signal, context.sampleRate));
  }

  /** The faint sound against freezing. It is no part of the replies either. */
  keepAwake(on: boolean): void {
    this.awake = on;
    // The media file has the same sound in it.
    const context = on && !this.file.isRunning ? this.context : undefined;
    if (this.faint?.context === context) return;
    this.faint?.stop();
    this.faint = context && keepAwake(context);
  }

  /** For the debug window: what could make it silent or quieter while the page is out of sight. */
  get now() {
    const { context } = this;
    const track = this.stream?.getAudioTracks()[0];
    return {
      state: context?.state ?? "none",
      /** Seconds that the sound has really run. */
      clock: context?.currentTime ?? 0,
      volume: this.volume,
      loudness: this.loudness,
      rate: context?.sampleRate,
      faint: this.faint !== undefined,
      file: this.file.isRunning,
      playing: this.isPlaying && !this.paused,
      /** Seconds until it is heard, by the browser. Another way to the headset has another one. */
      delay: context?.outputLatency ?? 0,
      track,
    };
  }

  /** The reply that can be heard now, or is about to be. */
  get current(): string | undefined {
    return this.playing.keys().next().value;
  }

  get isPlaying(): boolean {
    return this.playing.size > 0;
  }

  /** It was played or stopped, whatever the hub still says about it. */
  isOver(entry: string): boolean {
    return this.stopped.has(entry);
  }

  private fromSpeaker(data: {
    entry?: string;
    ms?: number;
    end?: boolean;
    level?: number;
    volume?: number;
    loudness?: number;
  }): void {
    if (data.level !== undefined) return this.events.replyLevel(data.level);
    const stopped = this.stopped.has(data.entry!);
    const doubts = this.doubtsAbout(data.entry!, data.end === true && !stopped);
    if (data.end) {
      this.playing.delete(data.entry!);
      this.stopped.add(data.entry!);
      this.tones.look();
    }
    this.volume = this.isPlaying ? data.volume! : 1;
    this.loudness = this.isPlaying ? data.loudness : undefined;
    this.events.played(data.entry!, data.ms!, data.end === true, doubts, stopped);
  }

  private doubtsAbout(entry: string, end: boolean): Doubt[] {
    const now = this.moment();
    const watch = this.watched.get(entry) ?? new Watch(now);
    watch.look(now);
    if (end)
      this.watched.delete(entry); // A stopped one may go on.
    else this.watched.set(entry, watch);
    return watch.doubts;
  }

  private moment(): Moment {
    const { context } = this;
    // Zero, as long as the browser can't tell.
    const out = context?.getOutputTimestamp?.().contextTime || undefined;
    return {
      at: Date.now(),
      hidden: document.hidden,
      running: context?.state === "running",
      clock: context?.currentTime ?? 0,
      out,
      delay: context?.outputLatency ?? 0,
      devices: JSON.stringify([
        this.microphoneName,
        this.speakerName,
        this.microphones.length,
        this.speakers.length,
      ]),
    };
  }

  /** Hanging up: microphone and loudspeaker off, the loudspeaker after the last tone. */
  async end(tone?: Tone): Promise<void> {
    this.tones.clear();
    this.stop();
    this.asked++;
    this.file.stop();
    clearTimeout(this.later);
    this.device = undefined;
    this.failed.clear();
    this.hasPlayed = false;
    this.setOpen(false);
    this.mayClose = false; // Until the next call knows what the user has chosen.
    this.stream?.getTracks().forEach((track) => track.stop());
    const context = this.context;
    this.context = this.ready = this.stream = this.source = undefined;
    this.micNode = this.speaker = this.filter = undefined;
    this.playing.clear();
    this.stopped.clear();
    this.watched.clear();
    this.early = [];
    this.paused = false;
    this.microphone = "off";
    if (context) {
      context.onstatechange = null;
      if (tone && context.state === "running") {
        play(context, tone);
        await new Promise((done) => setTimeout(done, msOf(tone) + 100));
      }
      await context.close().catch(() => {});
    }
  }
}

export type PlayFrame = {
  entry: string;
  n: number;
  pcm?: string;
  last?: boolean;
  /** Only in the first one of a reply that goes on: its place there in milliseconds. */
  from?: number;
};
