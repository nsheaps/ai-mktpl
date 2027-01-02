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

Sessions on two of your computers can write to each other. Both need this plugin and the packages for the connection. The setup of agent-voice brings them: say yes only to its part `link`, about 10 MB. Nothing for hearing or the voice is needed. If the two versions don't fit together, `status` says which one to update.

1. Tell a session: "join for the other computer". It gives you a command for your own terminal. No session gets to see the code.
2. Run it with `new`. It shows a code once.
3. On the other computer, do the same with `join` and type the code there. `join` takes any code, so it also connects with a computer that has its code from a command.
4. For a code of your own, run `join` on both and type it. Then run `wait` on one of them, best the one that is always on.
5. `status` says whether the two are connected, and if not, why. `leave` ends it; run it on both.

**Or with a command, so that there is nothing to type.** On both computers, set the variable `AGENT_COMMS_PAIRING_CODE_COMMAND` to a command that prints the same code, such as your password manager's. It goes under `env` in `~/.claude/settings.json`, and counts for sessions that start after that:

```json
{ "env": { "AGENT_COMMS_PAIRING_CODE_COMMAND": "op read REFERENCE-OF-YOUR-ENTRY" } }
```

Any code will do, and capitals count. A long random one is best: whoever guesses it can connect as your other computer. Then tell a session on each computer to connect with the other one, and one of the two, best the one that is always on, to wait. The command runs once, not at each start. For a new code, tell a session on each computer to replace the connection.

Each session has to join by itself; the others stay unseen. With a new code each has to join again. A code is for these two computers only.

The code lies in `computer.json` in the data folder. Other accounts on the computer can't read it, but every program under your account can, and backups contain it. Whoever has the code can pose as your other computer. If that may have happened, run `leave` on both computers and make a new one.

## Codex

Codex on the same Mac can take part: see who is there, send, and fetch what others have sent. Put this into `~/.codex/config.toml`, with the whole path of this plugin's folder for `FOLDER`, such as `/Users/you/.claude/plugins/cache/ai-mktpl/agent-comms/<version>`. It changes with each version.

```toml
[mcp_servers.comms]
command = "/bin/sh"
args = ["FOLDER/session/bun.sh", "FOLDER/session/server.ts"]
```

If you have set `AGENT_COMMS_DIR`, give it there too, under `env`. Start a Claude Code session with this plugin first, and Codex in a terminal of its own.

**Messages don't arrive in Codex by themselves.** Ask it for them, or type: "Call comms_fetch with wait 50, again and again until a message comes, and show it to me." More is in [session/README.md](session/README.md#in-another-program-than-claude-code). This follows the documentation of Codex 0.180.0 and hasn't been tried with it yet.

## Settings

All are variables, and all are optional. Set them where every session gets them, for example under `env` in `~/.claude/settings.json`, except `AGENT_COMMS_BUN`. The background program takes them from the session that starts it, so a change counts from its next start.

| Variable                                  | What for                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_COMMS_DIR`                         | The data folder, in place of `~/.agent-comms`                                                                                                                                                                                                                                                |
| `AGENT_COMMS_JOIN`                        | `0` keeps a session out of the messages, see [session/README.md](session/README.md)                                                                                                                                                                                                          |
| `AGENT_COMMS_LISTEN_MINUTES`              | If the session drops out of a call, the page goes on listening for so many minutes, and the session gets the words when it is back. 5 if it isn't set, 0 to 30. Anything else counts as 5 and is noted in the log                                                                            |
| `AGENT_COMMS_PAIRING_CODE_COMMAND`        | A command that prints the code for [another computer](#another-computer)                                                                                                                                                                                                                     |
| `AGENT_COMMS_PAGE`                        | Another port for the page on this computer, in place of 28417. `none` turns that page off                                                                                                                                                                                                    |
| `AGENT_COMMS_BUN`                         | The whole path of another Bun, for both plugins, if the installed one is too old and can't be updated. If it isn't set, the first `bun` in the `PATH` counts. **Set this one in the environment that you start Claude Code from;** whether `env` in the settings is enough hasn't been tried |
| `AGENT_COMMS_MESSAGES_BETWEEN`            | So many messages may go between two sessions in an hour, both directions together. 60 if it isn't set. The next one is refused, and the sender is told from when it works again. Anything but a whole number from 1 on is noted in the log and counts as not set                             |
| `AGENT_COMMS_MESSAGES_TO_ONE`             | The same for all messages to one session together. 240 if it isn't set                                                                                                                                                                                                                       |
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
