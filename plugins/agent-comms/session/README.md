# Messages between sessions

How a Claude Code session finds other sessions on this Mac and exchanges messages with them. Everything goes through the background program.

| Tool          | What for                                                        |
| ------------- | --------------------------------------------------------------- |
| `comms_who`   | Lists the sessions that can be reached, with name, id and state |
| `comms_send`  | Sends to one or several, and says for each what became of it    |
| `comms_leave` | Takes this session out, for 30 days or until `comms_join`       |
| `comms_join`  | Brings it back                                                  |

Messages arrive by themselves: `watch.ts` runs as a [plugin monitor](https://code.claude.com/docs/en/plugins/components#monitors), and each line it prints reaches the session.

## Who is in

A session joins by itself once its monitor runs. That takes some seconds after the start, and until then the tools say so. It stays out

- with `AGENT_COMMS_JOIN=0`,
- as a worker that another session has started so that it joins no group,
- without a monitor, as with `claude -p`; after `comms_join` it can send, but not receive,
- after `comms_leave`.

`AGENT_COMMS_JOIN=1` overrides the second and third point.

## When a message counts as read

When the session has answered it, when a turn that began after it was printed has ended, or when two turns have ended since. Until then it is kept, for a day at most, and comes again after a restart, marked as repeated.

## Files

| File                                                                              | Content                                                          |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `server.ts`, `send.ts`                                                            | The tools                                                        |
| `watch.ts`                                                                        | The monitor. It never gets the words of a call                   |
| `member.ts`                                                                       | Decides whether the session takes part, and keeps the connection |
| `format.ts`                                                                       | What a message looks like, and how foreign text is made harmless |
| `hook.ts`                                                                         | Notes start, prompt and end of a turn                            |
| `store.ts`, `session-log.ts`                                                      | The small files in [STORAGE.md](../STORAGE.md), under `comms/`   |
| `fault.ts`                                                                        | Writes the place of a fault to standard error                    |
| `claude-pid.ts`, `env.ts`, `hub-client.ts`, `mcp.ts`, `receipts.ts`, `version.ts` | The same as in agent-voice                                       |
