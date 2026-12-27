/**
 * A fault must not end the tools or the watcher, but it must not disappear either. Standard error
 * doesn't reach the session. Only the place is written: the text of an error could contain a message.
 */
export function reportFaults() {
  const report = (e: unknown) => {
    const stack = e instanceof Error ? (e.stack ?? "") : "";
    const places = stack.split("\n").filter((line) => /^\s+at /.test(line));
    console.error([`agent-comms: ${e instanceof Error ? e.name : "fault"}`, ...places].join("\n"));
  };
  process.on("uncaughtException", report);
  process.on("unhandledRejection", report);
}
