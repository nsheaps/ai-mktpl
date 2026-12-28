#!/usr/bin/env bun
// Connects this computer to another one of the user, with one code. For the user's own terminal, never for an agent:
// the code would be in its record.
//
//   bun other-computer.ts new     makes a code and shows it once; type it on the other computer
//   bun other-computer.ts join    asks for the code of the other computer, without showing it
//   bun other-computer.ts status  says whether the two are connected, and if not, why
//   bun other-computer.ts leave   ends the connection and forgets the code
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { folder, version } from "./folder";

/** Without letters that look like digits. 26 of them are 130 random bits. */
const LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
const LENGTH = 26;

export function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LENGTH));
  return [...bytes].map((byte) => LETTERS[byte % LETTERS.length]).join("");
}

export const inGroups = (code: string): string => (code.match(/.{1,5}/g) ?? []).join("-");

/** As it was made, however it was typed. Nothing if it can't be a code. */
export function readCode(typed: string): string | undefined {
  const code = typed
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/o/g, "0")
    .replace(/[il]/g, "1");
  return code.length === LENGTH && [...code].every((c) => LETTERS.includes(c)) ? code : undefined;
}

const path = () => join(folder(), "computer.json");

function store(code: string, made: boolean): void {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  chmodSync(folder(), 0o700);
  const name = hostname().replace(/\.local$/, "") || "computer";
  const settings = { code, made, id: `pc-${crypto.randomUUID()}`, name };
  writeFileSync(`${path()}.new`, JSON.stringify(settings), { mode: 0o600 });
  renameSync(`${path()}.new`, path());
}

/** What is typed or pasted, up to the return key. Nothing of it is shown. */
function ask(question: string): Promise<string> {
  process.stdout.write(question);
  const { stdin } = process;
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let typed = "";
    const take = (text: string) => {
      for (const char of text) {
        if (char === "\u0003" || char === "\u0004") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (char === "\r" || char === "\n") {
          stdin.off("data", take);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          return resolve(typed);
        }
        typed = char === "\u007f" ? typed.slice(0, -1) : typed + char;
      }
    };
    stdin.on("data", take);
    stdin.resume();
  });
}

const HUB_MS = 3000;

/** Asks the hub. Nothing if none is running. */
async function askHub(): Promise<Record<string, unknown> | undefined> {
  const { promise, resolve } = Promise.withResolvers<Record<string, unknown> | undefined>();
  const hello = { v: 1, type: "hello", id: "1", role: "status", version };
  let rest = "";
  const timer = setTimeout(() => resolve(undefined), HUB_MS);
  try {
    const socket = await Bun.connect({
      unix: join(folder(), "run", "hub.sock"),
      socket: {
        data(_, bytes) {
          const lines = (rest + bytes.toString()).split("\n");
          rest = lines.pop() as string;
          for (const line of lines) {
            const frame = JSON.parse(line);
            if (frame.re === "2" || frame.type === "error") resolve(frame);
          }
        },
        close: () => resolve(undefined),
        error: () => resolve(undefined),
      },
    });
    const ask = { v: 1, type: "computer.status", id: "2" };
    socket.write(`${JSON.stringify(hello)}\n${JSON.stringify(ask)}\n`);
    const found = await promise;
    socket.end();
    return found;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function status(): Promise<string> {
  const found = await askHub();
  if (found?.type === "error") return "The agent-comms that is running is older. Update it.";
  if (!found)
    return `${existsSync(path()) ? "This computer has a code, but" : "This computer has no code, and"} agent-comms isn't running. It starts with a session that has it.`;
  if (found.how !== "here") return String(found.text);
  // The name was chosen over there.
  const name = String(found.name).replace(/[^\p{L}\p{N} ._'-]/gu, "?");
  return `Connected with ${name} since ${new Date(Number(found.since)).toLocaleTimeString()}.`;
}

const NEXT =
  "Then ask a session on each computer to join for the other computer. It can take a minute until they find each other; see with: status";

async function main(what: string | undefined): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Run this in your own terminal. An agent must not see the code.");
  if (what === "status") return status();
  if (what === "leave") {
    if (!existsSync(path())) return "This computer isn't connected to another one.";
    rmSync(path());
    return "The code is forgotten, and the connection ends now.";
  }
  if (what !== "new" && what !== "join")
    throw new Error("Say what to do: new, join, status or leave.");
  if (existsSync(path()))
    throw new Error("This computer has a code already. End that connection first, with: leave");
  if (what === "new") {
    const code = newCode();
    store(code, true);
    return `Type this code on the other computer, after the same command with "join":\n\n  ${inGroups(code)}\n\nWhoever has it can write to your sessions that have joined. It isn't shown again.\n${NEXT}`;
  }
  const code = readCode(await ask("The code from the other computer (it isn't shown): "));
  if (!code) throw new Error("This is no such code. Nothing was changed.");
  store(code, false);
  return `Stored. ${NEXT}`;
}

if (import.meta.main)
  try {
    console.log(await main(process.argv[2]));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
