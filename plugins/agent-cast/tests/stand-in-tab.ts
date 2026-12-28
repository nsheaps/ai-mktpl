#!/usr/bin/env bun
// A stand-in for Chrome that mirrors a tab: answers on the pipe as Chrome does and reaches only the
// stand-in device. STAND_IN_TAB is {port, name, log, finds?, twice?, closes?, keeps?, slow?}. `finds` is after
// how many milliseconds it finds the device, or false. `closes`: somebody closes its window, while it
// "mirrors" or while it "searches". `keeps`: the device goes on showing it after Chrome has ended.
// `slow`: how many milliseconds later than Chrome says so it begins on the device.
import { appendFileSync, createReadStream, writeSync } from "node:fs";
import { connect } from "node:tls";
import { encode } from "../src/wire.ts";

const {
  port,
  name,
  log,
  finds = 10,
  twice,
  closes,
  keeps,
  slow,
} = JSON.parse(process.env.STAND_IN_TAB!);
let mirrors = false;
const url = process.argv.find((one) => one.startsWith("--app="))!.slice("--app=".length);
const say = (reply: object) => writeSync(4, `${JSON.stringify(reply)}\0`);
appendFileSync(log, `started ${process.argv.slice(2).join(" ")}\n`);

function sinks(session?: string): void {
  const sink = { name, id: "sink", session };
  say({ method: "Cast.sinksUpdated", params: { sinks: twice ? [sink, sink] : [sink] } });
}

/** Tells the device something, as Chrome does over a connection of its own. */
async function tell(payload: object): Promise<void> {
  const device = connect({ host: "127.0.0.1", port, rejectUnauthorized: false });
  device.on("error", () => {});
  await new Promise<void>((ready) => device.once("secureConnect", ready));
  const text = JSON.stringify({ ...payload, requestId: 1 });
  const namespace = "urn:x-cast:com.google.cast.receiver";
  device.write(encode({ source: "chrome", destination: "receiver-0", namespace, text }));
  await Bun.sleep(50);
  device.end();
}

async function end(): Promise<void> {
  if (mirrors && !keeps) await tell({ type: "STOP", sessionId: "ours-1" });
  process.exit(0);
}

async function answer(id: number, method: string): Promise<void> {
  appendFileSync(log, `${method}\n`);
  let result: object = {};
  if (method === "Target.getTargets")
    result = { targetInfos: [{ type: "page", targetId: "t", url }] };
  if (method === "Target.attachToTarget") result = { sessionId: "tab" };
  if (method === "Cast.enable" && closes === "searches") setTimeout(end, 50);
  else if (method === "Cast.enable" && finds !== false) setTimeout(sinks, finds);
  if (method === "Cast.startTabMirroring") {
    mirrors = true;
    const begin = () => tell({ type: "LAUNCH", appId: "0F5096E8" });
    if (slow) setTimeout(begin, slow);
    else await begin();
  }
  say({ id, result });
  if (method === "Browser.close") await end();
  if (method !== "Cast.startTabMirroring") return;
  sinks("Mirroring");
  if (closes === "mirrors") setTimeout(end, 100);
}

let rest = "";
createReadStream("", { fd: 3, encoding: "utf8" }).on("data", (piece) => {
  const texts = (rest + piece).split("\0");
  rest = texts.pop()!;
  for (const text of texts) {
    const { id, method } = JSON.parse(text);
    void answer(id, method);
  }
});
