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

Start a new session and type `/agent-voice-next:setup`. It shows what is missing, with size, licence and source, and fetches nothing without a yes. It also shows whether the installed Claude Code is too old. If Bun is too old or the setup isn't done, each new session says so in one line, one thing at a time. It names an old Claude Code only if that one tells its version. Without the models a call still works: you type, and replies come as text.

## Use

- `/agent-voice-next:call` opens the call and gives you a code for the page. You can also just ask the session for it.
- `/agent-voice-next:call stop` leaves it.
- `/agent-voice-next:call <code>` opens it with a code of yours.

What you say reaches the session by itself, and it answers aloud. A table, a list or a link it can show on the page without reading it out.

Depending on the permission mode, Claude Code may ask in the session before a tool runs, also before the call's own: until you have answered there, no reply comes in the call. If the question is about one of the call's own tools and offers not to ask again for it, choosing that saves you the next ones. For other tools, leave the questions on.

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

| Setting                  | What for                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Command for the code** | A command that prints your code, such as your password manager's. It runs with the session's whole environment. Empty: a new code each time |
| **Voice**                | Name of the voice for replies. Empty: the usual one                                                                                         |
| **Address of the page**  | Only for a page somewhere else, such as for your phone. Empty: the page from this computer, see [below](#the-page)                          |

As variables: `AGENT_VOICE_PAGE` goes before the setting for the page. `AGENT_VOICE_QUIET=1` keeps a call silent until you click, type or unmute on the page, for a page that stays open at night. The data folder and what else both plugins share is in [agent-comms](../agent-comms/README.md#settings).

## The page

**If you set nothing, the page comes from your own computer.** With a new code the session gives you one link with the code in it. It works only on this computer; don't pass it on. With a code of your own, from the variable, the setting or the chat, you get only the address. The session says which code to type, and doesn't show it.

**For a phone or another computer** the page has to be at an `https://` address, see [agent-comms](../agent-comms/README.md#the-page). Put that address into **Address of the page**. The session then never makes one link of address and code, because in one link the page's server would see the code.

The address has to begin with `https://`, or with `http://` at `127.0.0.1` or `localhost`, and must have no user name or password in it. Anything else counts as not set. The session shows the whole address in the chat, so put nothing secret into it.

## Where the code comes from

The first of these that there is:

1. The code you tell the session.
2. After a restart of the session, the one it had. The background program still has it in memory.
3. The variable `AGENT_VOICE_CODE`. The call then opens by itself at the start. **Every program that the session starts can read this variable,** so the setting below is better. See also [a session started by another one](#a-code-from-another-session).
4. The setting **Command for the code**.
5. A new one: three short words with a digit each.

After a restart the session goes back only into the call it was in. If the code belongs to another one, it opens nothing and asks you.

The code is kept in memory only, never in a file or a log of these plugins. What else can keep it is in [STORAGE.md of agent-comms](../agent-comms/STORAGE.md#outside-the-data-folder).

### A code from another session

A session that is started by another one inherits `AGENT_VOICE_CODE`, too. It leaves the call alone as long as the other one is in it, and `call_open` makes a new code there. If the other one has crashed or is being restarted, it opens the call at once. To move the call to it, tell it the code.

**Command for the code** counts for every session. A new session opens no call by itself with it, but `call_open` in a second session gets the same code, and takes the call over from the first.

## Folders

| Folder     | Part                                                                        |
| ---------- | --------------------------------------------------------------------------- |
| `speech/`  | Hearing and voice, one program for all sessions                             |
| `session/` | What a session has: the tools, the watcher that hands over words, the hooks |
| `hooks/`   | Which hooks run                                                             |
| `skills/`  | The commands `call` and `setup`                                             |

The licence is in [LICENSE](LICENSE). It doesn't cover the word list for new codes, `session/words.txt`: that comes from the EFF, see [DEPENDENCIES.md](DEPENDENCIES.md).
