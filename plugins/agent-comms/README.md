# agent-comms

Lets Claude Code sessions on one Mac find each other and exchange messages. It also makes the connection for voice calls with the plugin [agent-voice](../agent-voice-next/README.md).

**In development.** Behaviour and files can still change.

| To read                                | What is in it                                       |
| -------------------------------------- | --------------------------------------------------- |
| [WHAT-IT-DOES.md](WHAT-IT-DOES.md)     | Programs, connections, who sees what, limits        |
| [STORAGE.md](STORAGE.md)               | What is written, where, for how long, how to remove |
| [DEPENDENCIES.md](DEPENDENCIES.md)     | What comes from others, with licences               |
| [link/README.md](link/README.md)       | How a call is connected                             |
| [page/README.md](page/README.md)       | The page: building it, what it connects to          |
| [session/README.md](session/README.md) | Messages between sessions                           |

## Install

It needs a Mac, [Bun](https://bun.sh) 1.4.0 or later and Claude Code 2.1.296 or later. Claude Code from its native installer is meant to work, but hasn't been tried yet. This plugin alone doesn't tell you if one of them is too old; the setup of agent-voice does.

```
/plugin marketplace add nsheaps/ai-mktpl
/plugin install agent-comms@ai-mktpl
```

Then start a new session. Messages between sessions work at once and need nothing else. For calls, install agent-voice as well; its setup brings the packages for the connection.

## Another computer

Sessions on two of your computers can write to each other. Both need this plugin, and the packages for the connection, which the setup of agent-voice brings. If the two versions don't fit together, `status` says which one to update.

1. Tell a session: "join for the other computer". It gives you a command for your own terminal. No session gets to see the code.
2. Run it with `new`. It shows a code once.
3. On the other computer, do the same with `join` and type the code there.
4. `status` says whether the two are connected, and if not, why. `leave` ends it; run it on both.

**Or with 1Password, so that there is nothing to type.** Both computers need its command line program `op`, turned on in the settings of the 1Password app.

1. Make an entry in a vault that both computers can see, with a random password of 20 characters or more.
2. Tell a session on each computer to connect with that entry, and give it the reference, such as `op://vault/entry/password`. On one of the two, best the one that is always on, tell it to wait for the other.
3. 1Password asks for your fingerprint, again after each start of the background program. If you refuse, it is only asked again when a session is told to connect.

The sessions never see the password. With several accounts in 1Password, set `OP_ACCOUNT`.

Each session has to join by itself; the others stay unseen. With a new code each has to join again. A code is for these two computers only.

The code lies in `computer.json` in the data folder; with 1Password only the reference does, and the code is made from the password in memory. Other accounts on the computer can't read it, but every program under your account can, and backups contain it. Whoever has the code can pose as your other computer. If that may have happened, run `leave` on both computers and make a new one.

## Settings

All are variables, and all are optional. Set them where every session gets them, for example under `env` in `~/.claude/settings.json`, except `AGENT_COMMS_BUN`. The background program takes them from the session that starts it, so a change counts from its next start.

| Variable                                  | What for                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_COMMS_DIR`                         | The data folder, in place of `~/.agent-comms`                                                                                                                                                                                                                                                |
| `AGENT_COMMS_JOIN`                        | `0` keeps a session out of the messages, see [session/README.md](session/README.md)                                                                                                                                                                                                          |
| `AGENT_COMMS_LISTEN_MINUTES`              | If the session drops out of a call, the page goes on listening for so many minutes, and the session gets the words when it is back. 5 if it isn't set, 0 to 30. Anything else counts as 5 and is noted in the log                                                                            |
| `AGENT_COMMS_PAGE`                        | Another port for the page on this computer, in place of 28417. `none` turns that page off                                                                                                                                                                                                    |
| `AGENT_COMMS_BUN`                         | The whole path of another Bun, for both plugins, if the installed one is too old and can't be updated. If it isn't set, the first `bun` in the `PATH` counts. **Set this one in the environment that you start Claude Code from;** whether `env` in the settings is enough hasn't been tried |
| `AGENT_COMMS_MESSAGES_BETWEEN`            | So many messages may go between two sessions in an hour, both directions together. 60 if it isn't set. The next one is refused, and the sender is told from when it works again. Anything but a whole number from 1 on is noted in the log and counts as not set                             |
| `AGENT_COMMS_MESSAGES_TO_ONE`             | The same for all messages to one session together. 240 if it isn't set                                                                                                                                                                                                                       |
| `AGENT_COMMS_OP`                          | The whole path of 1Password's `op`, if it is neither where Homebrew or its installer put it nor in the `PATH`                                                                                                                                                                                |
| `AGENT_COMMS_BROKERS`, `AGENT_COMMS_STUN` | Other servers for connecting, see [link/README.md](link/README.md)                                                                                                                                                                                                                           |

## The page

You talk in a call from a page in the browser. The background program builds it from this folder and serves it at `http://localhost:28417/`, to this computer only. The session gives you the link.

A phone or another computer can't open that one. For them, put the built page at an `https://` address and set that address in agent-voice, under **Address of the page**. How to build it is in [page/README.md](page/README.md).

## Folders

| Folder     | Part                                                                      |
| ---------- | ------------------------------------------------------------------------- |
| `hub/`     | The background program, one for each user account                         |
| `link/`    | The connection between page and Mac                                       |
| `page/`    | The page for the browser, and the program that serves it on this computer |
| `session/` | What a session has: tools, watcher and hooks for messages                 |

The licence is in [LICENSE](LICENSE).
