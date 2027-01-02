// A stand-in for Agent Cast with a device whose page gets no direct connection. Touches no network.
import { createInterface } from "node:readline";

const say = (line: object) => console.log(JSON.stringify(line));
const page = (data: object) => say({ type: "message", data: { v: 1, ...data } });

say({ type: "opened" });
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.type === "canvas.room") {
    page({ type: "canvas.stage", stage: "code", ms: 1200 });
    page({ type: "canvas.stage", stage: "problem", ms: 1300, detail: "two\nlines\u001b[31m" });
    page({ type: "canvas.over-cast", on: true });
  }
  if (message.type === "canvas.tasks") {
    const { revision, tasks } = message;
    page({ type: "canvas.shown", revision, width: 1280, height: 720, ratio: 1, chrome: 120 });
    page({ type: "canvas.chosen", number: 9999 }); // Not on the list.
    page({ type: "canvas.chosen", number: tasks[0].number });
  }
  if (message.type === "canvas.taken") page({ type: "canvas.stage", stage: "page", ms: 5000 });
}
say({ type: "closed", end: true, why: "It now says: showing its Cast screen, nothing running." });
