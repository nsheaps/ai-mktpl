# agent-voice

Talk with a Claude Code session: open a page, say something, hear the reply. Speech is recognised and made on your Mac.

**In development.** For now the plugin's name is `agent-voice-next`. Behaviour and files can still change.

| To read                                      | What is in it                                       |
| -------------------------------------------- | --------------------------------------------------- |
| [WHAT-IT-DOES.md](WHAT-IT-DOES.md)           | Programs, connections, who can do what, limits      |
| [STORAGE.md](STORAGE.md)                     | What is written, where, for how long, how to remove |
| [DEPENDENCIES.md](DEPENDENCIES.md)           | Packages, models and programs from others           |
| [speech/README.md](speech/README.md)         | Hearing and voice, and their settings               |
| [skills/setup/page.md](skills/setup/page.md) | The page: joining, talking, typing                  |

## Install

It needs a Mac with an Apple chip, [Bun](https://bun.sh) 1.4.0 or later, Claude Code 2.1.296 or later and the plugin [agent-comms](../agent-comms/README.md). For the voice also [Ollama](https://ollama.com) 0.40.9 or later. Claude Code from its native installer is meant to work, but hasn't been tried yet.

```
/plugin marketplace add nsheaps/ai-mktpl
/plugin install agent-comms@ai-mktpl
/plugin install agent-voice-next@ai-mktpl
```

Start a new session and type `/agent-voice-next:setup`. It shows what is missing, with size, licence and source, and fetches nothing without a yes. Until that is done, each new session reminds you in one line. Without the models a call still works: you type, and replies come as text.

## Use

- `/agent-voice-next:call` opens the call and gives you a code for the page. You can also just ask the session for it.
- `/agent-voice-next:call stop` leaves it.
- `/agent-voice-next:call <code>` opens it with a code of yours.

What you say reaches the session by itself, and it answers aloud. A table, a list or a link it can show on the page without reading it out.

| Tool                    | What for                                                                        |
| ----------------------- | ------------------------------------------------------------------------------- |
| `call_open`, `call_end` | Open the call, leave it                                                         |
| `call_answer`           | Say something, with another written text if wanted                              |
| `call_history`          | Look up earlier words, for example after compacting                             |
| `call_status`           | Is the call open, is somebody there, muted or talking                           |
| `call_tasks`            | Priority, on hold, open questions: what the session's own task tools don't have |
| `call_put_out`          | Put the page out of the call, only when you ask for it                          |

## Settings

In `/config`:

| Setting                  | What for                                                                                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Command for the code** | A command that prints your code, such as your password manager's. It runs with the session's whole environment. Empty: a new code each time                                                                 |
| **Voice**                | Name of the voice for replies. Empty: the usual one                                                                                                                                                         |
| **Address of the page**  | Where you open the page. With a new code the session tells you this address. It has to begin with `https://`, or with `http://` at `127.0.0.1` or `localhost`, and must have no user name or password in it |

As variables: `AGENT_VOICE_PAGE` goes before the setting for the page. `AGENT_VOICE_QUIET=1` keeps a call silent until you click, type or unmute on the page, for a page that stays open at night. The data folder and what else both plugins share is in [agent-comms](../agent-comms/README.md#settings).

## Where the code comes from

The first of these that there is:

1. The code you tell the session.
2. After a restart of the session, the one it had. The background program still has it in memory.
3. The variable `AGENT_VOICE_CODE`. The call then opens by itself at the start. **Every program that the session starts can read this variable,** so the setting below is better.
4. The setting **Command for the code**.
5. A new one: three short words with a digit each.

After a restart the session goes back only into the call it was in. If the code belongs to another one, it opens nothing and asks you.

## Folders

| Folder     | Part                                                                        |
| ---------- | --------------------------------------------------------------------------- |
| `speech/`  | Hearing and voice, one program for all sessions                             |
| `session/` | What a session has: the tools, the watcher that hands over words, the hooks |
| `hooks/`   | Which hooks run                                                             |
| `skills/`  | The commands `call` and `setup`                                             |

The licence is [the marketplace's](../../LICENSE.md).
