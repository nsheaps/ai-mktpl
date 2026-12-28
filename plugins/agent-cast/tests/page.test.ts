// Pages, with a stand-in for Chrome.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Page } from "../src/page.ts";
import { pictureFrom } from "../src/picture.ts";

const before = process.env.CHROME_PATH;
let folder: string;
let ending: AbortController;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "agent-cast-test-"));
  ending = new AbortController();
  process.env.CHROME_PATH = join(import.meta.dir, "stand-in-chrome.ts");
  chrome({});
});

afterEach(async () => {
  if (before === undefined) delete process.env.CHROME_PATH;
  else process.env.CHROME_PATH = before;
  delete process.env.STAND_IN_CHROME;
  await rm(folder, { recursive: true });
});

type Behaviour = {
  way?: string[];
  then?: string;
  late?: string;
  status?: number;
  hangs?: boolean;
  title?: string;
  dies?: boolean;
};
function chrome(behaviour: Behaviour): void {
  process.env.STAND_IN_CHROME = JSON.stringify({ log: join(folder, "log"), ...behaviour });
}

const log = () => Bun.file(join(folder, "log")).text();
// A number, so that the filter asks no name server. The stand-in opens nothing.
const START = "http://127.0.0.1/start";
const open = () => pictureFrom(START, ending.signal);

async function expectNoProfile(): Promise<void> {
  const profile = /--user-data-dir=(\S+)/.exec(await log())![1]!;
  await expect(readdir(profile)).rejects.toThrow("ENOENT");
}

test("a page comes from an empty profile that is gone afterwards", async () => {
  chrome({ way: ["https://example.com/", "https://example.org/news?page=2"] });
  expect((await open()).type).toBe("image/png");
  await expectNoProfile();
});

test("Chrome starts without its casting, and with no way around the filter", async () => {
  await open();
  const started = (await log()).split("\n")[0]!;
  for (const option of [
    "--headless=new",
    "--disable-features=MediaRouter",
    "--proxy-server=http://127.0.0.1:",
    "--proxy-bypass-list=<-loopback>",
    // With the space: Chrome ignores `--force-webrtc-…`, which has the same end.
    " --webrtc-ip-handling-policy=disable_non_proxied_udp",
  ])
    expect(started).toContain(option);
});

test("a redirect to an address with a code isn't followed", async () => {
  chrome({ way: ["https://example.com/landed?code=EXAMPLE", "https://example.com/after"] });
  const said = await open().then(String, (error: Error) => error.message);
  expect(said).toContain("leads to an address that isn't shown");
  expect(said).not.toContain("EXAMPLE");
  expect(await log()).toContain("Fetch.failRequest");
  expect(await log()).not.toContain("captureScreenshot");
  await expectNoProfile();
});

test("an address with a code that a script sets is noticed as well", async () => {
  chrome({ then: `${START}#EXAMPLE` });
  await expect(open()).rejects.toThrow("leads to an address that isn't shown");
});

test("one that a script sets while the picture is taken is noticed, too", async () => {
  chrome({ late: `${START}?code=EXAMPLE` });
  await expect(open()).rejects.toThrow("leads to an address that isn't shown");
  expect(await log()).toContain("captureScreenshot");
});

test("the page of a call is never shown", async () => {
  chrome({ title: "Voice call" });
  await expect(open()).rejects.toThrow("This is the page of a call.");
});

test("an error page isn't shown", async () => {
  chrome({ status: 404 });
  await expect(open()).rejects.toThrow("answers with error 404");
});

test("interrupted while Chrome works: Chrome has ended and the profile is gone", async () => {
  chrome({ hangs: true });
  const picture = open();
  void picture.catch(() => {});
  while (!(await log().catch(() => "")).includes("Page.navigate")) await Bun.sleep(10);
  ending.abort();
  await expect(picture).rejects.toThrow("Interrupted");
  await expectNoProfile();
});

test("if Chrome ends by itself, nobody waits for it", async () => {
  chrome({ dies: true });
  const begun = Date.now();
  await expect(open()).rejects.toThrow("Chrome couldn't open the page.");
  expect(Date.now() - begun).toBeLessThan(3000);
  await expectNoProfile();
});

test("interrupted before Chrome starts, or while a name is looked up, it doesn't start", async () => {
  const early = Page.open(process.env.CHROME_PATH!, new URL(START), ending.signal, []);
  void early.catch(() => {});
  ending.abort(); // `open` has got as far as the lookup.
  await expect(early).rejects.toThrow("Interrupted. Nothing was shown.");
  await expect(open()).rejects.toThrow("Interrupted. Nothing was shown.");
  await expect(log()).rejects.toThrow("ENOENT");
});

// Only where Agent Comms is in the folder beside this one.
const callPage = Bun.file(join(import.meta.dir, "../../agent-comms/page/src/index.html"));
test.skipIf(!(await callPage.exists()))("the call page has what it is recognised by", async () => {
  // If this fails because the page has a new title, `check` in src/page.ts needs it, too.
  const html = await callPage.text();
  expect(html).toContain("<title>Voice call</title>");
  expect(html).toContain('<meta name="page-version"');
});
