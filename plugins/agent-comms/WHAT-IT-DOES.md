# What agent-comms does

Hearing, the voice and the call's tools are in [agent-voice](../agent-voice-next/WHAT-IT-DOES.md).

## What runs

Everything runs in your account, without administrator rights. Nothing starts when you log in, and nothing is fetched while it runs.

| Program                                  | When                                                                                                          | What for                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A tool server, a watcher and short hooks | With each session                                                                                             | Messages between sessions                                             |
| The background program, `hub/main.ts`    | From the first session until ten minutes after the last session has ended and the last page has left its call | Passes on messages and keeps calls together                           |
| The page's server, `page/own.ts`         | Started and ended by the background program                                                                   | Builds the page once for each version, and serves it to this computer |
| The link, `link/mac/main.ts`             | From the first call until the background program ends                                                         | The connection to the page                                            |

The background program and what it starts get only a fixed list of names from the session's environment, in [session/env.ts](session/env.ts). So no token of the session stays with them.

## Connections

**Messages between sessions never leave the Mac.** The programs talk through a file in the data folder that only your account can open. No program waits for connections from outside on a fixed port.

**The page on this computer** is served at `localhost`, port 28417, or one of the next nine if another program has that one. Only this computer can reach it, but every account on it can. They see the empty page; to join a call they need its code. The server fetches nothing and hands out only the page's own files.

**On a Mac shared with people you don't trust,** use a page at an `https://` address instead, at a host you trust. While the background program is off, another account can take the port, and a reloaded tab or a bookmark with the code in it would then hand it the code.

Only calls use the internet, also with the page from this computer:

| To whom                                                   | What for                         | What they see                                                                                              |
| --------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `broker.emqx.io` and `broker.hivemq.com`, public and free | Page and Mac find each other     | Internet addresses, times, sizes, an id made from the code, a random id of the page. The content is sealed |
| `stun.cloudflare.com` and `stun.l.google.com`             | Each side learns its own address | That address                                                                                               |
| The browser with the page                                 | Sound, text, tasks               | Everything in the call. Direct and encrypted, over free UDP ports, with no server in between               |

**The brokers are in use as long as a session or a page is in the call,** and for up to ten minutes after both have left. A page that you leave open in a call keeps everything running, also without a session. Hang up or close it to end that.

One more comes from Bun, which runs all of this: if Bun itself crashes, it can send a report to its makers at `bun.report`. `DO_NOT_TRACK=1` in the session's environment turns that off, also for the background programs.

What the setup of agent-voice fetches, and from where, is in [its own list](../agent-voice-next/WHAT-IT-DOES.md#connections).

## Limits

- **The code is the key.** Whoever has it can join the call. Somebody who records the sealed messages at a broker can try codes at home; each try costs time and 128 MiB of memory. A new code from agent-voice is one of about 23 million million (44 bits). For a code that you use again and again, take a longer one.
- **No proxy.** Variables such as `HTTPS_PROXY` aren't passed on to the background programs, because they can hold a password. Where every program has to use a proxy, no call can be connected. Certificates from `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE` are passed on.
- **A full disk** can end the background program or the link, and the call with it. What is said then can get lost.
- **No relay.** Some networks allow no direct connection. Then there is no call.
- **Messages come from other sessions, not from you.** They are marked as such, and the session is told never to take them for your approval. That is an instruction to the model, not a lock.
- **Everything that runs in your account** can read the data folder and talk to the background program.
