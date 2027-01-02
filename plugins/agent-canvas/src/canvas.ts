// One canvas: a room of its own, the tasks that go into it, and what comes back.
// Never the room of a call: only one page fits in there, and this one would put the user out.
import { randomBytes } from "node:crypto";
import type { MacLink } from "../agent-comms/link/mac/link";
import {
  type Board,
  type FromPage,
  type Room,
  type Stage,
  STAGES,
  type ToPage,
} from "./messages.ts";

type Tasks = Pick<Board, "tasks" | "counts">;

/** The way over the Cast connection, if a device runs the page as its receiver. */
export type CastWay = { send(message: ToPage): void };

const number = (value: unknown, most: number) =>
  typeof value === "number" && value >= 0 && value <= most ? value : undefined;

/** Words from the page go to a session's terminal: one short line of letters. */
const line = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
        .trim()
        .slice(0, 160)
    : "";

export class Canvas {
  readonly room: Room;
  private readonly link: MacLink;
  private board: Board | undefined;
  private revision = 0;
  private cast: CastWay | undefined;
  private overCast = false;
  private hasCode = false;
  private connected = false;
  private stage: Stage | undefined;

  constructor(
    Link: typeof MacLink,
    private readonly title: string,
    private readonly say: (text: string) => void,
    ways: Omit<Room, "code"> = {},
  ) {
    // 128 random bits, for this one time.
    this.room = { code: randomBytes(16).toString("hex"), ...ways };
    this.link = new Link({
      ...ways,
      events: {
        open: (page) => {
          this.connected = true;
          this.say("page connected directly");
          if (this.board) this.link.send(page, this.board);
        },
        frame: (page, frame) =>
          this.heard(frame, (answer) => void this.link.send(page, { ...answer })),
        gone: () => this.say("page gone"),
      },
    });
  }

  async open(): Promise<void> {
    await this.link.listen(this.room.code);
  }

  close(): void {
    this.link.stop();
  }

  show(tasks: Tasks): void {
    this.board = {
      v: 1,
      type: "canvas.tasks",
      revision: ++this.revision,
      title: this.title,
      ...tasks,
    };
    for (const page of this.link.connected) this.link.send(page, { ...this.board });
    if (this.overCast) this.cast?.send(this.board);
  }

  /** Gives the receiver the code, again until it says that it has it. */
  async connectCast(cast: CastWay, everyMs = 2000, times = 30): Promise<void> {
    this.cast = cast;
    for (let time = 0; time < times && !this.hasCode; time++) {
      cast.send({ v: 1, type: "canvas.room", ...this.room });
      await Bun.sleep(everyMs);
    }
    if (!this.hasCode) this.say("problem: the receiver never answered");
  }

  /** From the page on this Mac, before it has a connection: only how far it is. */
  heardFromHere(message: unknown): void {
    if ((message as { type?: unknown } | undefined)?.type === "canvas.stage")
      this.heard(message, () => {});
  }

  /** Says so if no page has ever connected directly, and how far it came. */
  complain(ms: number): void {
    if (this.connected) return;
    const far = this.stage ? `last stage: ${this.stage}` : "the page has said nothing at all";
    this.say(`problem: no direct connection after ${Math.round(ms / 1000)}s, ${far}`);
  }

  heardOverCast(message: unknown): void {
    this.heard(message, (answer) => this.cast?.send(answer));
  }

  private heard(from: unknown, answer: (message: ToPage) => void): void {
    if (from === null || typeof from !== "object") return;
    const message = from as Partial<Record<string, unknown>> & { type?: FromPage["type"] };
    if (message.v !== 1) return;
    if (message.type === "canvas.stage") {
      const stage = STAGES.find((one) => one === message.stage);
      if (!stage) return;
      if (stage === "code") this.hasCode = true;
      this.stage = stage;
      const seconds = ((number(message.ms, 1e9) ?? 0) / 1000).toFixed(1);
      const detail = line(message.detail);
      this.say(`stage ${stage} after ${seconds}s${detail && `: ${detail}`}`);
    }
    if (message.type === "canvas.shown") {
      const [width, height] = [number(message.width, 1e5), number(message.height, 1e5)];
      const ratio = number(message.ratio, 100);
      const chrome = number(message.chrome, 1e4);
      this.say(
        `shown revision ${number(message.revision, 1e9)} at ${width}x${height}, ratio ${ratio}${chrome ? `, Chrome ${chrome}` : ""}`,
      );
    }
    if (message.type === "canvas.chosen") {
      const task = this.board?.tasks.find((one) => one.number === message.number);
      if (!task) return;
      this.say(`chosen #${task.number}`);
      answer({ v: 1, type: "canvas.taken", number: task.number });
    }
    if (message.type === "canvas.over-cast") {
      this.overCast = message.on === true;
      this.say(this.overCast ? "no direct connection: over Cast, as a stopgap" : "direct again");
      if (this.overCast && this.board) this.cast?.send(this.board);
    }
  }
}
