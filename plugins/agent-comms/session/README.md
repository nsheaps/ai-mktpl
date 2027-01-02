# Messages between sessions

How a Claude Code session finds other sessions on this Mac, or on the user's other computer once both have joined, and exchanges messages with them. Everything goes through the background program.

| Tool                   | What for                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `comms_who`            | Lists the sessions that can be reached, with name, id and state                                 |
| `comms_send`           | Sends to one or several, and says for each what became of it                                    |
| `comms_other_computer` | Lets this session and those on the user's other computer see and reach each other. Off at first |
| `comms_fetch`          | Gives the messages that have come. Only in a program other than Claude Code                     |
| `comms_leave`          | Takes this session out, for 30 days or until `comms_join`                                       |
| `comms_join`           | Brings it back                                                                                  |

Messages arrive by themselves: `watch.ts` runs as a [plugin monitor](https://code.claude.com/docs/en/plugins/components#monitors), and each line it prints reaches the session.

## Who is in

A session joins by itself once its monitor runs. That takes some seconds after the start, and until then the tools say so. It stays out

- with `AGENT_COMMS_JOIN=0`,
- as a worker that another session has started so that it joins no group,
- without a monitor, as with `claude -p`; after `comms_join` it can send, but not receive,
- after `comms_leave`.

`AGENT_COMMS_JOIN=1` overrides the second and third point.

## In another program than Claude Code

Such a program runs `server.ts` as a plain MCP server; how to set up Codex is in the [README](../README.md#codex). It has no monitor, so it gets one more tool, `comms_fetch`, and `mail.ts` runs the watcher for it and keeps what that prints. What has been fetched counts as read. `comms_who` shows the program by the name it gives when it connects.

- Nobody is told that a message has come: it waits until the program fetches, or for a day.
- The session has a new id after each start, so messages for the one before don't reach it.
- A Claude Code session with agent-comms has to have been started on the same data folder before, or the background program can't be found.
- One session per process: several in one count as one.
- Start it in a terminal of its own. Inside a Claude Code session it would count as that session.
- If the program gives up on a call without saying so, what that call fetched is lost.

## When a message counts as read

When the session has answered it, when a turn that began after it was printed has ended, or when two turns have ended since. Until then it is kept, for a day at most, and comes again after a restart, marked as repeated.

If a send ends without a certain answer, `comms_send` remembers its `key` for 5 minutes. The same text to the same receivers then goes out with that key, so the hub makes no second message of it. A key is used for one repeat only and is forgotten once there is an answer.

## Files

| File                                                          | Content                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `server.ts`, `send.ts`                                        | The tools                                                                           |
| `watch.ts`                                                    | The monitor. It never gets the words of a call                                      |
| `mail.ts`                                                     | Runs the watcher for another program, and keeps the messages until they are fetched |
| `member.ts`                                                   | Decides whether the session takes part, and keeps the connection                    |
| `format.ts`                                                   | What a message looks like, and how foreign text is made harmless                    |
| `hook.ts`                                                     | Notes start, prompt and end of a turn                                               |
| `store.ts`, `session-log.ts`                                  | The small files in [STORAGE.md](../STORAGE.md), under `comms/`                      |
| `fault.ts`                                                    | Writes the place of a fault to standard error                                       |
| `mcp.ts`                                                      | The protocol for tools. agent-voice has an earlier form of it                       |
| `env.ts`                                                      | What a program in the background gets of the session's environment                  |
| `claude-pid.ts`, `hub-client.ts`, `receipts.ts`, `version.ts` | The same as in agent-voice                                                          |
