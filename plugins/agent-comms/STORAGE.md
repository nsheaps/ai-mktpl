# What agent-comms stores

Everything is in the data folder, `~/.agent-comms` or `AGENT_COMMS_DIR`, readable only for your account. What agent-voice puts there is in [its own list](../agent-voice-next/STORAGE.md).

**The background program clears up when it starts and then every hour while it runs.** If it isn't started again, nothing is cleared.

| What                                                                   | Where                        | How long                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What was said and typed in a call, and the replies                     | `calls/<call>/history.jsonl` | Seven days after the call was last used, then the whole call goes. **A call that is used again and again keeps everything, without an end**                                                        |
| Words on their way to the session, also answers and comments on tasks  | `calls/<call>/open.jsonl`    | They wait for the session for seven days at most. **Their text stays in the file after that,** until the call is opened again after a break or is deleted. While a call stays open there is no end |
| State of a call: which session, which page, times                      | `calls/<call>/state.json`    | As long as the call                                                                                                                                                                                |
| Messages between sessions, with their text                             | `messages.jsonl`             | Until the next clearing after they were read, or after one day                                                                                                                                     |
| Known sessions: title, folder, ids                                     | `sessions.jsonl`             | One day after they were last there                                                                                                                                                                 |
| Course of a running session: title, folder, start and end of its turns | `comms/pid-….jsonl`          | Until it has ended and another session starts                                                                                                                                                      |
| Mark that a session has left the messages                              | `comms/left-…`               | 30 days, then until another session starts                                                                                                                                                         |
| Log of the background program: times, sizes, states, no words          | `log/hub.log`                | Seven days                                                                                                                                                                                         |
| Log of the connection: the same, without addresses                     | `log/link.log`               | Seven days, cleared about once a day while calls are in use                                                                                                                                        |
| Error output of the link                                               | `log/link.out.log`           | Until the link's next start. **No end in days**                                                                                                                                                    |
| How the background program is started, its lock and its connection     | `start.json`, `run/`         | **No end.** Small, and without words                                                                                                                                                               |
| Packages for the connection                                            | `packages/link-…/`           | **No end.** Those of an earlier version stay as well                                                                                                                                               |

**Never written:** the sound, and the code of a call. The background program has both in memory only, and forgets the code at the latest ten minutes after session and page have left.

## Outside the data folder

- **Claude Code keeps its own record of each session** in `~/.claude/projects/`, with the words of a call in it, and with the code if it was named in the chat. Its setting [`cleanupPeriodDays`](https://code.claude.com/docs/en/settings) says for how long. These plugins never touch it.
- How long the public brokers keep addresses and times is up to them.

## Removing everything

Uninstalling the plugins leaves the data folder. End all sessions, hang up or close the page, wait ten minutes until the background program has ended, and delete the folder. That removes the data of agent-voice too, except its voice, which is in Ollama's folder.
