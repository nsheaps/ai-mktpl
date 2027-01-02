// Agent Cast as a child: it opens the page on one device and passes messages on, a line of JSON each.
// The room's code goes through this pipe only: not into an argument, a file or a log.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ToPage } from "./messages.ts";

/** Beside this plugin in a checkout. An installed one has its command in the session's PATH. */
function agentCast(): string {
  const beside = join(import.meta.dir, "../../agent-cast/bin/agent-cast");
  const program = existsSync(beside) ? beside : Bun.which("agent-cast");
  if (!program) throw new Error("A TV needs the plugin agent-cast as well, and it isn't there.");
  return program;
}
/** For the device and Chrome to end. */
const END_MS = 60_000;

export type Cast = {
  send(message: ToPage): void;
  /** Its exit code: also when somebody has closed the page on the device. */
  ended: Promise<number>;
  /** Ends what it has started, and gives its exit code; undefined if it didn't end by itself. */
  close(): Promise<number | undefined>;
};

export function startCast(
  device: string,
  /** The receiver's ID, or the page's address on this Mac for Chrome to mirror. */
  what: { app: string } | { url: string },
  events: {
    opened(before?: string): void;
    message(data: unknown): void;
    said(text: string): void;
    /** Its last sentence: that it has ended, and what the device says since. */
    over(text: string): void;
  },
  program = agentCast(),
  told: { nobodyWatching?: boolean; replace?: string } = {},
): Cast {
  const how = "app" in what ? ["--app", what.app] : [what.url];
  const word = [
    ...(told.nobodyWatching ? ["--nobody-watching"] : []),
    ...(told.replace ? ["--replace", told.replace] : []),
  ];
  const child = Bun.spawn([process.execPath, program, "open", "--on", device, ...word, ...how], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const listening = (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const piece of child.stdout) {
      const lines = (rest + decoder.decode(piece, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const text of lines) {
        const line = JSON.parse(text);
        if (line.type === "opened") events.opened(line.before);
        else if (line.type === "message") events.message(line.data);
        else if (line.type === "closed") (line.end ? events.over : events.said)(line.why);
      }
    }
  })().catch(() => {});
  const ended = Promise.all([child.exited, listening]).then(([code]) => code);
  return {
    ended,
    send(message) {
      if (child.exitCode !== null) return;
      child.stdin.write(`${JSON.stringify(message)}\n`);
      void child.stdin.flush();
    },
    async close() {
      // The end of its input tells it to clean up, also if this program is killed.
      await child.stdin.end();
      const code = await Promise.race([ended, Bun.sleep(END_MS).then(() => undefined)]);
      if (code === undefined) child.kill();
      return code;
    },
  };
}
