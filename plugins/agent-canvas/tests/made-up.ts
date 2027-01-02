// Made-up tasks in a folder of their own, in the form in which Claude Code keeps them.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type MadeUp = { subject: string; status: string; blockedBy?: string[] };

export const EXAMPLE: Record<number, MadeUp> = {
  3: { subject: "#3: Water the plants on the balcony", status: "completed" },
  4: { subject: "#4: Sort the photos from the lake", status: "completed" },
  7: { subject: "#7: Order new filters for the coffee machine", status: "completed" },
  12: {
    subject: "#12: Plan the route for the bicycle tour along the river",
    status: "in_progress",
  },
  14: {
    subject: "#14: Compare three tents and write down what each one weighs",
    status: "in_progress",
  },
  15: { subject: "#15: Repair the garden gate", status: "in_progress" },
  16: { subject: "#16: Book the campsite", status: "pending", blockedBy: ["12"] },
  18: { subject: "#18: Pack the bags", status: "pending", blockedBy: ["14", "16"] },
  19: { subject: "#19: Ask the neighbours to look after the cat", status: "pending" },
  20: { subject: "#20: Check brakes, lights and tyres of both bicycles", status: "pending" },
  21: { subject: "#21: Print the timetable of the ferry", status: "pending" },
  22: { subject: "#22: Write to someone@example.com about the spare key", status: "pending" },
};

export class Folder {
  private constructor(readonly path: string) {}

  static async make(tasks: Record<number, MadeUp> = EXAMPLE): Promise<Folder> {
    const folder = new Folder(await mkdtemp(join(tmpdir(), "agent-canvas-tasks-")));
    for (const [id, task] of Object.entries(tasks)) await folder.set(Number(id), task);
    return folder;
  }

  async set(id: number, task: MadeUp): Promise<void> {
    const all = { id: String(id), description: "Never shown", blocks: [], blockedBy: [], ...task };
    await writeFile(join(this.path, `${id}.json`), JSON.stringify(all));
  }

  async remove(): Promise<void> {
    await rm(this.path, { recursive: true, force: true });
  }
}
