#!/usr/bin/env bun
/** The speech process: connects to the hub of agent-comms and serves it until it isn't needed. */
import { join } from "node:path";
import { Hub } from "./hub.ts";
import { logger } from "./log.ts";
import { isRenewed } from "./packages.ts";
import { engines, Service } from "./service.ts";
import { folder, startSettings } from "./settings.ts";
import { Status } from "./status.ts";
import { version } from "./package.json";

const note = logger(folder());
const { settings, fault } = startSettings();

const hub = new Hub({
  socket: join(folder(), "run", "hub.sock"),
  version,
  note,
  onFrame: (frame) => service.frame(frame),
  onHub: (fresh) => {
    if (fresh) service.reset();
    void service.warm();
  },
});
const status = new Status(hub.send, fault);
const service = new Service(engines(settings, status, note), status, settings, hub.send, note);

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
  process.on(signal, () => hub.close(signal));
// The hub starts it anew then, and only a new process can use the new packages.
setInterval(() => isRenewed() && hub.close("new-packages"), 2000).unref();
const why = await hub.over;
note("end", { why });
await service.close();
process.exit(why === "version" ? 1 : 0);
