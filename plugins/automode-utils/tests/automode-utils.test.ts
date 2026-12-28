/** Tests for bin/automode-utils. Only temporary settings and state folders; never the real settings. */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BIN = resolve(import.meta.dir, "../bin/automode-utils");
const TTY = resolve(import.meta.dir, "with-tty.py");
const SECRET = "made-up-secret-not-a-real-key-123";

function world(
  autoMode: unknown | null = {
    allow: ["$defaults", "old allow rule"],
    soft_deny: ["$defaults"],
    hard_deny: ["$defaults", "never x"],
  },
) {
  const dir = mkdtempSync(join(tmpdir(), "amr-"));
  const settings = join(dir, "settings.json");
  const base: Record<string, unknown> = {
    env: { SOME_API_KEY: SECRET },
    permissions: { deny: ["Bash(rm -rf /:*)"], defaultMode: "auto" },
  };
  if (autoMode !== null) base.autoMode = autoMode;
  writeFileSync(settings, JSON.stringify(base, null, 2));
  chmodSync(settings, 0o600);
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: dir,
    AUTO_MODE_RULES_SETTINGS: settings,
    AUTO_MODE_RULES_STATE: join(dir, "state"),
  };
  return { dir, settings, env, read: () => JSON.parse(readFileSync(settings, "utf8")) };
}
type W = ReturnType<typeof world>;
// stdin is /dev/null and there is no controlling terminal, like a command a Claude session runs.
function run(w: W, args: string[]) {
  const r = spawnSync("/bin/bash", [BIN, ...args], {
    encoding: "utf8",
    env: w.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
function runTty(w: W, answer: string, args: string[], extraEnv: Record<string, string> = {}) {
  const r = spawnSync("python3", ["-I", TTY, answer, "/bin/bash", BIN, ...args], {
    encoding: "utf8",
    env: { ...w.env, ...extraEnv },
  });
  return { code: r.status ?? -1, out: r.stdout + r.stderr };
}
const propose = (w: W, list: string, how: "--add" | "--remove", rule: string) =>
  run(w, [
    "propose",
    "--list",
    list,
    how,
    rule,
    "--why",
    "test reason",
    "--blocked",
    "a test command",
  ]);

describe("the state folder", () => {
  test("keeps the plugin's earlier name, so that backups and proposals from before are still found", () => {
    const w = world();
    const { AUTO_MODE_RULES_STATE: _, ...rest } = w.env;
    const old = { ...w, env: { ...rest, XDG_STATE_HOME: join(w.dir, "xdg") } } as unknown as W;
    expect(propose(old, "allow", "--add", "Reading the build log is fine").code).toBe(0);
    expect(readdirSync(join(w.dir, "xdg"))).toEqual(["auto-mode-rules"]);
  });
});

describe("propose", () => {
  test("saves a proposal and leaves the settings file untouched", () => {
    const w = world();
    const before = readFileSync(w.settings, "utf8");
    const r = propose(w, "allow", "--add", "Running mise run test");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing in the settings changed");
    expect(readFileSync(w.settings, "utf8")).toBe(before);
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(1);
  });
  test("refuses hard_deny, unknown lists, $defaults, empty and multi-line rules, and a missing --why", () => {
    const w = world();
    expect(propose(w, "hard_deny", "--remove", "never x").code).toBe(1);
    expect(propose(w, "permissions", "--add", "x").code).toBe(1);
    expect(propose(w, "allow", "--remove", "$defaults").code).toBe(1);
    expect(propose(w, "allow", "--add", "   ").code).toBe(1);
    expect(propose(w, "allow", "--add", "line one\nline two").code).toBe(1);
    const r = run(w, ["propose", "--list"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--list needs a value");
    expect(run(w, ["propose", "--list", "allow", "--add", "x"]).code).toBe(1);
  });
});

describe("list", () => {
  test("prints the autoMode lists and proposals, never other settings", () => {
    const w = world();
    propose(w, "soft_deny", "--add", "Deleting branches");
    const r = run(w, ["list"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("old allow rule");
    expect(r.out).toContain("never x");
    expect(r.out).toContain("add in soft_deny: Deleting branches");
    expect(r.out + r.err).not.toContain(SECRET);
    expect(r.out).not.toContain("rm -rf");
  });
  test("without AUTO_MODE_RULES_SETTINGS it reads the settings in CLAUDE_CONFIG_DIR, not ~/.claude", () => {
    const w = world();
    const { AUTO_MODE_RULES_SETTINGS: _, ...rest } = w.env;
    const r = spawnSync("/bin/bash", [BIN, "list"], {
      encoding: "utf8",
      env: { ...rest, HOME: join(w.dir, "elsewhere"), CLAUDE_CONFIG_DIR: w.dir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("old allow rule");
  });
});

describe("apply", () => {
  test("refuses without a terminal and writes nothing", () => {
    const w = world();
    propose(w, "allow", "--add", "Running mise run test");
    const before = readFileSync(w.settings, "utf8");
    const r = run(w, ["apply"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no terminal");
    expect(readFileSync(w.settings, "utf8")).toBe(before);
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(1);
  });
  test("piping yes into stdin does not count as a confirmation", () => {
    const w = world();
    propose(w, "allow", "--add", "Running mise run test");
    const r = spawnSync("/bin/bash", [BIN, "apply"], {
      encoding: "utf8",
      env: w.env,
      input: "yes\n",
      detached: true,
    });
    expect(r.status).toBe(1);
    expect(w.read().autoMode.allow).not.toContain("Running mise run test");
  });
  test("shows plain words and a diff, and stops on any answer but yes", () => {
    const w = world();
    propose(w, "allow", "--add", "Running mise run test");
    const before = readFileSync(w.settings, "utf8");
    const r = runTty(w, "y", ["apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Add to the allow list:");
    expect(r.out).toContain("Why: test reason");
    expect(r.out).toContain("What was blocked: a test command");
    expect(r.out).toContain('+    "Running mise run test"');
    expect(r.out).toContain("Nothing written");
    expect(r.out).not.toContain(SECRET);
    expect(readFileSync(w.settings, "utf8")).toBe(before);
  });
  test("writes after yes: only autoMode changes, $defaults kept, backup has mode 600, file mode kept", () => {
    const w = world();
    propose(w, "allow", "--add", "Running mise run test");
    const before = w.read();
    const r = runTty(w, "yes", ["apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Written.");
    const after = w.read();
    expect(after.autoMode.allow).toEqual(["$defaults", "old allow rule", "Running mise run test"]);
    expect(after.autoMode.hard_deny).toEqual(before.autoMode.hard_deny);
    expect(after.permissions).toEqual(before.permissions);
    expect(after.env).toEqual(before.env);
    expect(statSync(w.settings).mode & 0o777).toBe(0o600);
    const backups = readdirSync(join(w.dir, "state/backups"));
    expect(backups.length).toBe(1);
    expect(statSync(join(w.dir, "state/backups", backups[0])).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(0);
    expect(readdirSync(join(w.dir, "state/applied")).length).toBe(1);
  });
  test("applies one proposal at a time, oldest first", () => {
    const w = world();
    propose(w, "allow", "--add", "first");
    propose(w, "allow", "--add", "second");
    runTty(w, "yes", ["apply"]);
    expect(w.read().autoMode.allow).toContain("first");
    expect(w.read().autoMode.allow).not.toContain("second");
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(1);
  });
  test("remove takes a rule out; a settings file without autoMode gets a list starting with $defaults", () => {
    const w = world();
    propose(w, "allow", "--remove", "old allow rule");
    runTty(w, "yes", ["apply"]);
    expect(w.read().autoMode.allow).toEqual(["$defaults"]);
    const v = world(null);
    propose(v, "environment", "--add", "This Mac is a personal development machine");
    runTty(v, "yes", ["apply"]);
    expect(v.read().autoMode).toEqual({
      environment: ["$defaults", "This Mac is a personal development machine"],
    });
  });
  test("writes through a symlink and keeps the link", () => {
    const w = world();
    const link = join(w.dir, "link.json");
    symlinkSync(w.settings, link);
    const env = { ...w.env, AUTO_MODE_RULES_SETTINGS: link };
    const v = { ...w, env };
    propose(v, "allow", "--add", "via link");
    runTty(v, "yes", ["apply"]);
    expect(w.read().autoMode.allow).toContain("via link");
    expect(spawnSync("test", ["-L", link]).status).toBe(0);
  });
  test("refuses a proposal file edited to name hard_deny", () => {
    const w = world();
    propose(w, "allow", "--add", "x");
    const dir = join(w.dir, "state/proposals");
    const f = join(dir, readdirSync(dir)[0]);
    writeFileSync(f, readFileSync(f, "utf8").replace('"allow"', '"hard_deny"'));
    const r = runTty(w, "yes", ["apply"]);
    expect(r.code).toBe(1);
    expect(w.read().autoMode.hard_deny).toEqual(["$defaults", "never x"]);
  });
  test("refuses when another write holds the lock, and leaves no temporary files", () => {
    const w = world();
    propose(w, "allow", "--add", "x");
    spawnSync("mkdir", ["-p", join(w.dir, "state/lock")]);
    const r = runTty(w, "yes", ["apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("another automode-utils write is running");
    expect(w.read().autoMode.allow).not.toContain("x");
    expect(readdirSync(join(w.dir, "state")).filter((f) => f.startsWith("."))).toEqual([]);
    expect(readdirSync(w.dir).filter((f) => f.startsWith(".settings"))).toEqual([]);
  });
  test("refuses to write when autoMode changed after the difference was shown", () => {
    const w = world();
    propose(w, "allow", "--add", "x");
    const edit = `jq '.autoMode.allow += ["added meanwhile"]' '${w.settings}' > '${w.settings}.new' && mv '${w.settings}.new' '${w.settings}'`;
    const r = runTty(w, "yes", ["apply"], { WITH_TTY_BEFORE_ANSWER: edit });
    expect(r.code).toBe(1);
    expect(r.out).toContain("changed after the difference was shown");
    expect(w.read().autoMode.allow).toEqual(["$defaults", "old allow rule", "added meanwhile"]);
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(1);
  });
  test("refuses a state folder inside a git repository", () => {
    const w = world();
    spawnSync("git", ["init", "-q", w.dir]);
    const r = propose(w, "allow", "--add", "x");
    expect(r.code).toBe(1);
    expect(r.err).toContain("inside a git repository");
  });
});

describe("discard", () => {
  test("drops a proposal; refuses ids with a path", () => {
    const w = world();
    propose(w, "allow", "--add", "x");
    const id = readdirSync(join(w.dir, "state/proposals"))[0].replace(/\.json$/, "");
    expect(run(w, ["discard", "../proposals/" + id]).code).toBe(1);
    expect(run(w, ["discard", ".hidden"]).code).toBe(1);
    expect(run(w, ["discard", id]).code).toBe(0);
    expect(readdirSync(join(w.dir, "state/proposals")).length).toBe(0);
  });
});

describe("secrets", () => {
  test("no file in the state folder holds anything from the settings but autoMode", () => {
    const w = world();
    propose(w, "allow", "--add", "x");
    runTty(w, "yes", ["apply"]);
    runTty(w, "yes", ["undo"]);
    const files = spawnSync("find", [join(w.dir, "state"), "-type", "f"], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean);
    expect(files.some((f) => f.includes("/backups/"))).toBe(true);
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("rm -rf");
    }
    const backup = files.find((f) => f.includes("/backups/"))!;
    expect(Object.keys(JSON.parse(readFileSync(backup, "utf8")))).toEqual(["autoMode"]);
  });
});

describe("undo", () => {
  test("says so when there is no backup", () => {
    const w = world();
    const r = runTty(w, "yes", ["undo"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("no backup to go back to");
  });
  test("a second undo puts the applied rule back (undo toggles)", () => {
    const w = world();
    propose(w, "allow", "--add", "toggled");
    runTty(w, "yes", ["apply"]);
    runTty(w, "yes", ["undo"]);
    expect(w.read().autoMode.allow).not.toContain("toggled");
    runTty(w, "yes", ["undo"]);
    expect(w.read().autoMode.allow).toContain("toggled");
  });
  test("puts autoMode back after yes, keeps later changes to other keys, and refuses without a terminal", () => {
    const w = world();
    propose(w, "allow", "--add", "to be undone");
    runTty(w, "yes", ["apply"]);
    const s = w.read();
    s.model = "changed later";
    writeFileSync(w.settings, JSON.stringify(s, null, 2));
    expect(run(w, ["undo"]).code).toBe(1);
    const r = runTty(w, "yes", ["undo"]);
    expect(r.code).toBe(0);
    const after = w.read();
    expect(after.autoMode.allow).toEqual(["$defaults", "old allow rule"]);
    expect(after.model).toBe("changed later");
    expect(r.out).not.toContain(SECRET);
  });
});
