#!/usr/bin/env bun
// Runs at the start of each session and writes down how the hub is started, so that agent-voice, which is
// installed elsewhere, can find it. It does not start the hub.
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folder, prepare, version } from "./folder";

const root = folder();
prepare(root);
const file = join(root, "start.json");
const own = `${file}.${process.pid}`;
// Bun would fetch a missing package by itself while it runs.
const command = [process.execPath, "--no-install", join(import.meta.dir, "main.ts")];
writeFileSync(own, `${JSON.stringify({ v: 1, command, version })}\n`, { mode: 0o600 });
renameSync(own, file);
