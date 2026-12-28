import { expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { checkAddress } from "../src/address.ts";
import { type Ask, findDevices, parseServices } from "../src/devices.ts";
import { serve } from "../src/serve.ts";
import { encode, Reader } from "../src/wire.ts";

// As dns-sd -Z prints it, with made-up devices.
const ZONE = String.raw`Browsing for _googlecast._tcp.local
_googlecast._tcp                                PTR     Example-TV-1._googlecast._tcp
Example-TV-1._googlecast._tcp                   SRV     0 0 8009 example-1.local. ; Replace with unicast FQDN of target host
Example-TV-1._googlecast._tcp                   TXT     "id=1" "md=Example Screen" "fn=Caf\195\169 \"TV\"" "ca=5"
Example-Group-2._googlecast._tcp                SRV     0 0 32000 example-2.local. ; Replace
Example-Group-2._googlecast._tcp                TXT     "id=2" "md=Google Cast Group" "fn=All rooms" "ca=36"
Example-Old\0323._googlecast._tcp               SRV     0 0 8009 example-3.local. ; Replace
`;

test("reads names, kinds and ports from dns-sd", () => {
  expect(parseServices(ZONE)).toEqual([
    {
      id: "1",
      name: 'Café "TV"',
      model: "Example Screen",
      kind: "screen",
      host: "example-1.local.",
      port: 8009,
    },
    {
      id: "2",
      name: "All rooms",
      model: "Google Cast Group",
      kind: "speaker group",
      host: "example-2.local.",
      port: 32000,
    },
    {
      id: String.raw`Example-Old\0323`,
      name: "Example-Old 3",
      model: "unknown",
      kind: "unknown",
      host: "example-3.local.",
      port: 8009,
    },
  ]);
});

test("a device can't change what the terminal shows", () => {
  const [device] = parseServices(ZONE.replace("All rooms", String.raw`A\027[2JB`)).slice(1);
  expect(device?.name).toBe("A [2JB");
});

test("a device without an address is left out", async () => {
  const ask: Ask = async ([mode, , host]) => {
    if (mode === "-Z") return ZONE;
    return host === "example-1.local."
      ? "10:00  Add  2  4  example-1.local.  192.0.2.7  120\n"
      : "";
  };
  expect(await findDevices(ask)).toMatchObject([{ id: "1", address: "192.0.2.7" }]);
});

test("addresses with a code, a key or a sign-in are refused, without repeating them", () => {
  const signIn = "EXAMPLE-1:x";
  for (const address of [
    "https://example.com/call?code=EXAMPLE-1",
    "https://example.com/call#code=EXAMPLE-1",
    "https://example.com/?accessToken=EXAMPLE-1",
    "https://example.com/?x-api-key=EXAMPLE-1",
    ...["passcode", "authcode", "accesscode", "joincode", "roomcode", "accesskey", "authkey"].map(
      (name) => `https://example.com/?${name}=EXAMPLE`,
    ),
    "https://example.com/?q=EXAMPLE1example1EXAMPLE1",
    "https://example.com/#EXAMPLE1example1EXAMPLE1",
    // The older form of the call's link: the code alone.
    "https://example.com/call/#EXAMPLE5 fox3 six7",
    "https://example.com/call/#EXAMPLE5%20fox3%20six7",
    "https://example.com/call/#EXAMPLE5+fox3+six7",
    "https://example.com/call/#EXAMPLE-efgh-ijkl",
    // Packed into a value, also twice.
    "https://example.com/?next=https%3A%2F%2Fexample.com%2F%3Fcode%3DEXAMPLE-1",
    "https://example.com/?next=%2Fcall%3Fcode%3DEXAMPLE-1",
    "https://example.com/?next=%252Fcall%253Fcode%253DEXAMPLE-1",
    "https://example.com/?a=%2F%3Fb%3D%252F%253Fcode%253DEXAMPLE-1",
    "https://example.com/?next=https%3A%2F%2Fexample.com%2F%23EXAMPLE-1",
    `https://${signIn}@example.com/`,
    "file:///EXAMPLE-1",
    "EXAMPLE-1",
  ]) {
    let said = "";
    try {
      checkAddress(address);
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).not.toBe("");
    expect(said).not.toContain("EXAMPLE");
  }
});

test("ordinary addresses are fine", () => {
  for (const address of [
    "https://example.com/keyboards?design=blue&zipcode=1&keyword=tv",
    "http://127.0.0.1:8000/report.html?page=3",
    "https://example.com/?next=https%3A%2F%2Fexample.org%2Fnews%3Fpage%3D2&q=what%3F",
  ])
    expect(checkAddress(address).href).toBe(address);
});

test("the picture is there only at its address, only for the device, only until it's closed", async () => {
  const picture = { bytes: new Uint8Array([1, 2, 3]), type: "image/png" };
  const forUs = serve(picture, "127.0.0.1", "127.0.0.1");
  expect((await fetch(new URL("/", forUs.url))).status).toBe(404);
  expect(await (await fetch(forUs.url)).bytes()).toEqual(picture.bytes);
  // Not at the Mac's other addresses. This asks the Mac itself; nothing leaves it.
  const others = Object.values(networkInterfaces()).flatMap((all) => all ?? []);
  const other = others.find(({ family, internal }) => family === "IPv4" && !internal);
  if (other) {
    const there = forUs.url.replace("127.0.0.1", other.address);
    await expect(fetch(there, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
  }
  expect(await forUs.close(1000)).toBe(true);
  await expect(fetch(forUs.url)).rejects.toThrow();

  const forOther = serve(picture, "127.0.0.1", "192.0.2.1");
  expect((await fetch(forOther.url)).status).toBe(404);
  await forOther.close(1000);
});

test("messages survive any cut and any length", () => {
  const messages = ["", "é", "x".repeat(300), "y".repeat(20_000)].map((text) => ({
    source: "a",
    destination: "b",
    namespace: "c",
    text,
  }));
  const bytes = Buffer.concat(messages.map(encode));
  for (const size of [1, 5, 1000]) {
    const reader = new Reader();
    const read = [];
    for (let at = 0; at < bytes.length; at += size)
      read.push(...reader.read(bytes.subarray(at, at + size)));
    expect(read).toEqual(messages);
  }
  expect(() => new Reader().read(Buffer.from("GET / HTTP/1.1"))).toThrow("Not a Cast message");
});
