# agent-comms

Lets Claude Code sessions on one Mac find each other and exchange messages. It also makes the connection for voice calls with the plugin [agent-voice](../agent-voice-next/README.md).

**In development.** Behaviour and files can still change.

| To read                                | What is in it                                       |
| -------------------------------------- | --------------------------------------------------- |
| [WHAT-IT-DOES.md](WHAT-IT-DOES.md)     | Programs, connections, who sees what, limits        |
| [STORAGE.md](STORAGE.md)               | What is written, where, for how long, how to remove |
| [DEPENDENCIES.md](DEPENDENCIES.md)     | What comes from others, with licences               |
| [link/README.md](link/README.md)       | How a call is connected                             |
| [session/README.md](session/README.md) | Messages between sessions                           |

## Install

It needs a Mac, [Bun](https://bun.sh) 1.4.0 or later and Claude Code 2.1.296 or later. Claude Code from its native installer is meant to work, but hasn't been tried yet.

```
/plugin marketplace add nsheaps/ai-mktpl
/plugin install agent-comms@ai-mktpl
```

Then start a new session. Messages between sessions work at once and need nothing else. For calls, install agent-voice as well; its setup brings the packages for the connection.

## Settings

All are variables, and all are optional. Set them where every session gets them, for example under `env` in `~/.claude/settings.json`. The background program takes them from the session that starts it, so a change counts from its next start.

| Variable                                  | What for                                                                                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_COMMS_DIR`                         | The data folder, in place of `~/.agent-comms`                                                                                                                                                                     |
| `AGENT_COMMS_JOIN`                        | `0` keeps a session out of the messages, see [session/README.md](session/README.md)                                                                                                                               |
| `AGENT_COMMS_LISTEN_MINUTES`              | If the session drops out of a call, the page goes on listening for so many minutes, and the session gets the words when it is back. 5 if it isn't set, 0 to 30. Anything else counts as 5 and is noted in the log |
| `AGENT_COMMS_BROKERS`, `AGENT_COMMS_STUN` | Other servers for connecting, see [link/README.md](link/README.md)                                                                                                                                                |

## The page

You talk in a call from a page in the browser. Its address is a setting of agent-voice, **Address of the page**.

The page isn't in this folder yet; it comes before the first release.

## Folders

| Folder     | Part                                                      |
| ---------- | --------------------------------------------------------- |
| `hub/`     | The background program, one for each user account         |
| `link/`    | The connection between page and Mac                       |
| `session/` | What a session has: tools, watcher and hooks for messages |

The licence is [the marketplace's](../../LICENSE.md).
