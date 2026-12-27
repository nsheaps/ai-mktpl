#!/usr/bin/env bun
/** The same speech without a hub: text to a sound file, and a sound file to text. */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { FRAME_BYTES, FRAME_MS, join, samples, type Send } from "./frames.ts";
import { installed } from "./macvoice.ts";
import { LIMIT_MS } from "./phonon.ts";
import { engines, Service } from "./service.ts";
import { readSettings } from "./settings.ts";
import { Status } from "./status.ts";
import { readWav, writeWav } from "./wav.ts";

const USAGE = `speech say [--voice <name>] [--markdown] (--out <file.wav> | --raw) [text]
    Text, or standard input, to sound. --raw writes PCM (16 kHz, mono, 16 bit) as it is made.
speech hear [--json] <file.wav | ->
    Sound to text. "-" reads PCM from standard input while it comes, until it ends.
    --json writes every frame, with times and live words.
speech voices
    Names of the Mac's own voices, used as mac:<name>. Nothing is ever played.

Voices: "default" (Imogen), "second" (as in speech.json), phonon:<name>,
and mac:<name> if "macVoices" is true there.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    voice: { type: "string", default: "default" },
    out: { type: "string" },
    raw: { type: "boolean", default: false },
    markdown: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});
const [command, ...rest] = positionals;

function fail(text: string): never {
  console.error(text);
  process.exit(1);
}

function start(send: Send): Service {
  const settings = readSettings();
  const told: Send = (frame) => {
    if (frame.type === "speech.state" && frame.state === "ready" && frame.text)
      console.error(frame.text);
    send(frame);
  };
  const status = new Status(told);
  return new Service(engines(settings, status, undefined, LIMIT_MS), status, settings, told);
}

async function say() {
  if (!values.out === !values.raw) fail(USAGE);
  const text = rest.length > 0 ? rest.join(" ") : await Bun.stdin.text();
  const parts: Buffer[] = [];
  let failed = "";
  const send: Send = (frame) => {
    if (frame.type === "say.failed") failed = String(frame.text);
    if (typeof frame.pcm !== "string") return;
    const sound = Buffer.from(frame.pcm, "base64");
    if (values.raw) process.stdout.write(sound);
    else parts.push(sound);
  };
  const service = start(send);
  service.speaker.make("cli", text, values.markdown ? "written" : "spoken", values.voice);
  await service.speaker.idle();
  await service.close();
  if (failed) fail(failed);
  if (values.out)
    writeFileSync(values.out, writeWav(samples(Buffer.concat(parts))), { mode: 0o600 });
}

async function hear() {
  const [file] = rest;
  if (!file || rest.length > 1) fail(USAGE);
  let failed = "";
  const send: Send = (frame) => {
    if (values.json) console.log(JSON.stringify({ v: 1, ...frame }));
    else if (frame.type === "heard.final") console.log(frame.text);
    // Without a hub nobody waits for a second try, so a failure ends the command.
    if (frame.type === "speech.state" && frame.state === "down") {
      failed = String(frame.text);
      stop();
    }
  };
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const service = start(send);
  const begun = Date.now();
  let n = 0;
  const push = (sound: Buffer) => {
    const at = begun + n * FRAME_MS;
    service.listener.audio({ stream: "cli", n: n++, at, pcm: samples(sound) });
  };
  const read = async () => {
    if (file === "-") {
      let kept = Buffer.alloc(0);
      for await (const chunk of Bun.stdin.stream()) {
        kept = Buffer.concat([kept, chunk]);
        for (; kept.length >= FRAME_BYTES; kept = kept.subarray(FRAME_BYTES))
          push(kept.subarray(0, FRAME_BYTES));
      }
      if (kept.length > 1) push(kept);
    } else {
      const pcm = readWav(readFileSync(file));
      const sound = Buffer.from(join([pcm]).buffer);
      for (let at = 0; at < sound.length; at += FRAME_BYTES)
        push(sound.subarray(at, at + FRAME_BYTES));
    }
    service.listener.mic(false);
    await service.listener.idle();
  };
  await Promise.race([read(), stopped]);
  await service.close();
  if (failed) fail(failed);
}

if (command === "say") await say();
else if (command === "hear") await hear();
else if (command === "voices" && !readSettings().macVoices)
  fail("The Mac's own voices are turned off.");
else if (command === "voices") console.log([...(await installed())].join("\n"));
else fail(USAGE);
process.exit(0);
