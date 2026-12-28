#!/usr/bin/env bun
// A stand-in for Chrome: answers on the pipe as Chrome does, opens no page and reaches nothing.
// STAND_IN_CHROME is {log, way?, then?, late?, status?, hangs?, title?, dies?}: `way` are the addresses to
// which the page redirects, `then` is one that a script sets later, `late` one that it sets while
// the picture is taken.
import { appendFileSync, createReadStream, writeSync } from "node:fs";

const {
  log,
  way = [],
  then,
  late,
  status = 200,
  hangs,
  title,
  dies,
} = JSON.parse(process.env.STAND_IN_CHROME!);
const PNG = Buffer.from("\x89PNG\r\n\x1a\n", "latin1").toString("base64");
const note = (text: string) => appendFileSync(log, `${text}\n`);
const say = (reply: object) => writeSync(4, `${JSON.stringify(reply)}\0`);
note(`started ${process.argv.slice(2).join(" ")}`);

const history = ["about:blank"];
let hops: string[] = [];
let going = 0;

/** Asks about the next address on the way, or arrives. */
function next(): void {
  const url = hops.shift();
  if (url) {
    history[1] = url;
    const params = { requestId: "r", frameId: "main", request: { url } };
    say({ method: "Fetch.requestPaused", params });
    return;
  }
  const params = { type: "Document", frameId: "main", response: { status } };
  say({ method: "Network.responseReceived", params });
  say({ id: going, result: {} });
  if (then) history.push(then);
  if (!hangs) say({ method: "Page.loadEventFired", params: {} });
}

function answer(id: number, method: string, params: Record<string, any>): object | undefined {
  switch (method) {
    case "Target.getTargets":
      return { targetInfos: [{ type: "page", targetId: "t" }] };
    case "Target.attachToTarget":
      return { sessionId: "tab" };
    case "Page.getFrameTree":
      return { frameTree: { frame: { id: "main" } } };
    case "Page.navigate":
      if (dies) process.exit(0);
      going = id;
      hops = [params.url, ...way];
      next();
      return undefined;
    case "Fetch.continueRequest":
      next();
      return {};
    case "Fetch.failRequest":
      say({ id: going, result: { errorText: "net::ERR_BLOCKED_BY_CLIENT" } });
      return {};
    case "Page.getNavigationHistory":
      return { entries: history.map((url) => ({ url })) };
    case "Runtime.evaluate":
      return { result: { value: title === "Voice call" } };
    case "Page.captureScreenshot":
      if (late) history.push(late);
      return { data: PNG };
    case "Browser.close":
      setTimeout(() => process.exit(0), 10);
  }
  return {};
}

let rest = "";
createReadStream("", { fd: 3, encoding: "utf8" }).on("data", (piece) => {
  const texts = (rest + piece).split("\0");
  rest = texts.pop()!;
  for (const text of texts) {
    const { id, method, params } = JSON.parse(text);
    note(`${method} ${params.url ?? ""}`);
    const result = answer(id, method, params);
    if (result) say({ id, result });
  }
});
