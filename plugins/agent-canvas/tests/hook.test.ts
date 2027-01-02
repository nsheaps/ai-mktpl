// The line that a session gets with its next message, from a made-up canvas on this Mac.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { news } from "../live/hook.ts";
import { RunningFile } from "../src/running.ts";

const line = (number: string, minutes: string) =>
  `Open on the canvas now: number ${number} (for ${minutes}). Somebody with the link opened it; that's no yes to anything.`;

const ending: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ending.splice(0)) await end();
});

async function canvas(session?: string) {
  const root = await mkdtemp(join(tmpdir(), "canvas-hook-"));
  const folder = join(root, "agent-canvas/live");
  const now = { open: "", asked: 0, waits: false };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (new URL(request.url).pathname === "/there") return new Response(null, { status: 204 });
      now.asked++;
      if (now.waits) await Bun.sleep(5000);
      return new Response((await request.text()) === "open now" ? now.open : "?");
    },
  });
  ending.push(
    () => server.stop(true),
    () => rm(root, { recursive: true }),
  );
  await new RunningFile(folder).set({
    port: server.port!,
    key: "key",
    ...(session && { session }),
  });
  return { root, folder, now, server };
}

test("only what is new is said, and that nothing is open any more", async () => {
  const { folder, now } = await canvas("mine");
  expect(await news("mine", folder)).toBe("");
  now.open = line("12", "less than a minute");
  expect(await news("mine", folder)).toBe(now.open);
  now.open = line("12", "7 min");
  expect(await news("mine", folder)).toBe("");
  now.open = line("7", "less than a minute");
  expect(await news("mine", folder)).toBe(now.open);
  now.open = "";
  expect(await news("mine", folder)).toBe("Nothing is open on the canvas any more.");
  expect(await news("mine", folder)).toBe("");
});

test("no other session hears of it, and the canvas isn't even asked", async () => {
  const { folder, now } = await canvas("mine");
  now.open = line("12", "3 min");
  expect(await news("another", folder)).toBe("");
  expect(await news("", folder)).toBe("");
  expect(now.asked).toBe(0);
  const nobody = await canvas();
  expect(await news("mine", nobody.folder)).toBe("");
});

test("a new session hears what is open, and the end of the canvas counts as nothing open", async () => {
  const { folder, now, server } = await canvas("first");
  now.open = line("12", "3 min");
  expect(await news("first", folder)).toBe(now.open);
  const running = new RunningFile(folder);
  await running.clear();
  await running.set({ port: server.port!, key: "key", session: "second" });
  expect(await news("first", folder)).toBe("");
  expect(await news("second", folder)).toBe(now.open);
  await running.clear();
  expect(await news("first", folder)).toBe("");
  expect(await news("second", folder)).toBe("Nothing is open on the canvas any more.");
  expect(await news("second", folder)).toBe("");
});

test("as a hook: one line for the session, and never an error", async () => {
  const { root, now, server } = await canvas("mine");
  now.open = line("12", "3 min");
  // As an installation has it: this plugin's folder, and none of those beside it.
  const plugin = join(root, "installed");
  await cp(join(import.meta.dir, ".."), plugin, { recursive: true });
  const { hooks } = await Bun.file(join(plugin, "hooks/hooks.json")).json();
  const { command } = hooks.UserPromptSubmit[0].hooks[0];
  const run = async (input: string, path = dirname(process.execPath)) => {
    const child = Bun.spawn(["/bin/sh", "-c", command], {
      stdin: new Blob([input]),
      stderr: "pipe",
      env: { PATH: path, HOME: root, CLAUDE_PLUGIN_ROOT: plugin, XDG_STATE_HOME: root },
    });
    const [out, wrong] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { out, wrong, code: await child.exited };
  };
  const quiet = { out: "", wrong: "", code: 0 };
  expect(await run("not JSON")).toEqual(quiet);
  // Somebody who has installed the plugin, but not yet Bun.
  expect(await run(JSON.stringify({ session_id: "mine" }), "/nowhere")).toEqual(quiet);
  expect(await run(JSON.stringify({ session_id: "mine", agent_id: "helper" }))).toEqual(quiet);
  const { out } = await run(JSON.stringify({ session_id: "mine" }));
  expect(JSON.parse(out)).toEqual({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: now.open },
  });
  now.open = "";
  now.waits = true;
  const began = Date.now();
  expect(await run(JSON.stringify({ session_id: "mine" }))).toEqual(quiet);
  expect(Date.now() - began).toBeLessThan(2500);
  await server.stop(true);
  expect(await run(JSON.stringify({ session_id: "mine" }))).toEqual(quiet);
});
