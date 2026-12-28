# The page: a call in the browser

The user opens this page, joins with a pairing code, talks with a Claude Code session on their Mac and reads along. It is static files. The only package in it is `@noble/hashes`, for the keys.

## Build

With Bun 1.4.5, from the folder that holds `page/` and `link/`:

```sh
(cd link && bun install --frozen-lockfile --ignore-scripts)
bun page/build.ts <folder>
```

- **The files** work under any path of an https address. To look at them on your own computer: `bun page/serve.ts <folder>`, which serves them at 127.0.0.1 only.
- **The version** comes from `.claude-plugin/plugin.json` beside `page/`. It stands in the page, in `version.json` and in the addresses of the files.
- **`licenses.txt`** has the licence texts of the packages in the bundle. The build stops if one has none.
- **`--preview`** is for a second address of the same site: it says "Preview", keeps everything under names of its own and only in its tab.
- **`--moved-to <path>`** is for an old address of the same site: the page there leads to the new one.

## Check a published page

The same source, version and Bun give the same files, byte for byte, whatever the folder is called. To check a page that somebody has put up, build the same version with the same Bun and compare: the build prints the SHA-256 of each file.

## The page on your own computer

The hub starts `own.ts` beside itself. It builds the page from this source and serves it at **http://localhost:28417/**, to this computer only.

- **Built once for each version,** into `~/.agent-comms/page/`. Nothing is fetched: the one package comes from beside the source or from the folder where the setup has put it.
- **Always the same port,** because the browser keeps your settings for each address, and the port is part of it. If another program has it for more than 5 seconds, the page takes one of the next nine, and the session tells you.
- **It ends with the hub.** The page that is open stays, but it can't be loaded again until the hub is back.
- **Only these files, only for reading, only under the names `localhost` and `127.0.0.1`.** Other websites can't read it or show it inside themselves.
- **The warning about a code from a link** is missing here if the code belongs to a call that is open on this computer. With any other code it's there: a stranger can send a link to this page, too.
- **It still needs the internet** to find the call, see below. A phone can't open it; for that there is the page at an https address.

**On a Mac that you share with people you don't trust, use a page at an https address instead.** While the hub is off, another account on the same Mac can take port 28417. If you then reload the page or open it from a bookmark, you get that other program. It would see the code in the address, could read what the page keeps in your browser, and could use the microphone if you have allowed it for good.

What the page keeps in your browser is listed in [STORAGE.md](../STORAGE.md).

## What it connects to

Nothing is loaded from another address: no scripts, styles, fonts or pictures. The page's content policy (at the top of `src/index.html`) allows scripts and styles only from its own address.

| Address                                               | What for                                                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| its own                                               | `version.json` and the page itself, to see whether there is a new version                                                                                                          |
| `broker.emqx.io:8084`, `broker.hivemq.com:8884`       | Public MQTT brokers, where page and Mac find each other. What goes through them is encrypted with keys from the code. They see a topic made from the code, IP addresses and times. |
| `stun.cloudflare.com:3478`, `stun.l.google.com:19302` | STUN servers. They tell the browser its own public address for the direct connection.                                                                                              |
| the user's Mac                                        | The call itself: sound, text and tasks go over a direct, encrypted WebRTC connection, and through none of the servers above.                                                       |

The addresses are in `link/common/meeting.ts`. The content policy allows any `wss:` address, not only these two, and WebSockets to the own computer, which are for tests.

**The code is the only key:** whoever has it can join the call.

- **Where it stands:** in the page's address during a call, as `?code=`. The page stores it nowhere else, but the browser keeps addresses in its history.
- **Who else sees it:** whoever serves the page, each time it is loaded with the code in its address: from a link, or at a reload during a call, also one by the page itself. Use a host you trust.
- **Guessing:** somebody who reads along at a broker can try out codes at leisure. Take a long one that nobody can guess; the page warns about easy ones.

## Files

| File                         | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `src/main.ts`, `begin.ts`    | Begins the page, with a code, a name and the mute setting if they were handed over      |
| `src/handover.ts`            | The one place that decides whether to join without a press                              |
| `src/old-page.ts`            | Takes over the settings of an earlier page at the same address                          |
| `src/call.ts`                | One call: joining, coming back, the microphone, history. Knows nothing about looks      |
| `src/sound.ts`, `worklet.ts` | Microphone and loudspeaker                                                              |
| `src/tones.ts`, `signals.ts` | Short sounds: who comes and goes, the connection, and what the session does             |
| `src/outbox.ts`              | Sound that the Mac has not settled yet                                                  |
| `src/view-*.ts`              | What is seen: people, transcript, tasks, windows                                        |
| `src/debug-*.ts`             | What the debug window says. Its copy takes only known words, numbers and versions       |
| `src/markdown.ts`            | Replies as elements, never as HTML                                                      |
| `src/update.ts`              | Reloads for a new version in a quiet moment                                             |
| `src/forward.ts`             | Goes to the page's new address, if `version.json` names one                             |
| `src/release.ts`             | When the microphone is really closed on a phone or tablet, for the keyboard's dictation |
| `own.ts`                     | Builds and serves the page on your own computer                                         |
| `../link/browser/`           | The connection to the Mac                                                               |
