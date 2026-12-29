#!/usr/bin/env bun
// Starts the hub, unless one is running already. Then it ends at once without an error.
//
//   AGENT_COMMS_DIR    folder in place of ~/.agent-comms
//   AGENT_COMMS_LINK   path of the link's main.ts, or "none" to run without a link; for tests
//   AGENT_COMMS_PAGE   port of the page on this computer in place of 28417, or "none". A test that starts a hub sets it,
//                      or it takes the user's port
//   AGENT_COMMS_SPEED  the hub's clock runs so many times faster; for tests
//   AGENT_COMMS_LISTEN_MINUTES  so long it goes on listening once the session is gone: 0 to 30, else 5
//   AGENT_COMMS_MESSAGES_BETWEEN, AGENT_COMMS_MESSAGES_TO_ONE  so many messages an hour, else 60 and 240
//   AGENT_COMMS_FINISHED_MS  so long the user must be quiet before the session gets their words; 0: at once
//   AGENT_COMMS_OP     path of 1Password's `op`, if it isn't in one of the usual places
import { existsSync } from "node:fs";
import { join } from "node:path";
import { folder, plugin, version } from "./folder";
import { Hub } from "./hub";
import { takeToken } from "./one-password";
import { pageCommand } from "./own-page";
import { buildOf } from "./versions";

const speed = Number(process.env.AGENT_COMMS_SPEED) || 1;
const link = process.env.AGENT_COMMS_LINK || join(plugin, "link", "mac", "main.ts");
const finished = process.env.AGENT_COMMS_FINISHED_MS;
const listen = process.env.AGENT_COMMS_LISTEN_MINUTES;
const page = pageCommand(plugin, folder(), process.env.AGENT_COMMS_PAGE);
const between = process.env.AGENT_COMMS_MESSAGES_BETWEEN;
const toOne = process.env.AGENT_COMMS_MESSAGES_TO_ONE;
const op = process.env.AGENT_COMMS_OP;
const token = takeToken();
const started = Date.now();

// Before the start, since that opens the socket at once: a signal without a handler just kills the hub.
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(
    signal,
    () => void starting.then((hub) => hub?.end(signal)).then(() => process.exit(0)),
  );
// The terminal of the session that started the hub may close.
process.on("SIGHUP", () => {});

const starting = Hub.start({
  folder: folder(),
  version,
  built: buildOf(plugin),
  now: () => started + Math.round((Date.now() - started) * speed),
  ...(finished ? { finishedMs: Number(finished) } : {}),
  ...(listen ? { listenMinutes: listen } : {}),
  ...(link !== "none" && existsSync(link)
    ? { link: [process.execPath, "--no-install", link] }
    : {}),
  onePassword: { ...(op ? { program: op } : {}), ...(token ? { token } : {}) },
  ...(page ? { page } : {}),
  ...(between ? { messagesBetween: between } : {}),
  ...(toOne ? { messagesToOne: toOne } : {}),
  ended: () => process.exit(0),
});

const hub = await starting;
if (!hub) process.exit(0);

process.on("uncaughtException", (error) => {
  hub.died(error);
  process.exit(1);
});
setInterval(() => hub.tick(), Math.max(10, 250 / speed));
