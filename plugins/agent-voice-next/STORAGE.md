# What agent-voice stores

The data folder is `~/.agent-comms` or `AGENT_COMMS_DIR`, readable only for your account. **The words of a call are kept by agent-comms:** see [its list](../agent-comms/STORAGE.md), also for removing everything.

| What                                                                                       | Where                                           | How long                                                                           |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| The plugin's own copy of the session's task list, and whether the session was in a call    | `voice/session-….jsonl`                         | See below                                                                          |
| Course of a running session: title, folder, model, how full its context is, when it worked | `voice/pid-….jsonl`                             | Until it has ended and another session starts                                      |
| Log of speech: times and sizes, no words                                                   | `log/speech.log`                                | Seven days, but cleared only when speech starts. **While it runs there is no end** |
| Error output of speech                                                                     | `log/speech.out.log`                            | Until speech starts again. **No end in days**                                      |
| Links to the voice's files, for the Ollama that speech starts                              | `speech-…` in the account's temporary folder    | Until speech ends. **After a crash the folder can stay**                           |
| Packages for hearing                                                                       | `packages/speech-…/`                            | **No end.** Those of an earlier version stay as well                               |
| Models for hearing                                                                         | `models/`                                       | **No end**                                                                         |
| The voice                                                                                  | Ollama's own folder, usually `~/.ollama/models` | **No end.** `ollama rm phonon` removes it, also for other programs                 |
| Your settings for speech, if you made any                                                  | `speech.json`                                   | **No end**                                                                         |
| The registry you named in the setup, and which models you declined                         | `registry`, `setup-without`                     | **No end**                                                                         |

**Never written:** what you say as sound, and the code of the call. Replies as sound are in memory only; if you switch on the Mac's own voices, each goes through a temporary file that is deleted at once. The setup's try of the speech does the same with one sentence.

## Task lists

**At every start of a session, agent-voice deletes its own files of sessions whose file hasn't changed for seven days.** That goes for all sessions with the same data folder. Such a file holds the plugin's copy of the task list that the page shows, and whether the session was in a call.

**Claude Code's own tasks and conversations aren't touched.** A session that comes back later still has them; only the page no longer shows the older tasks, and the session doesn't go back into its call by itself. The file of a session that is used again and again has no end.
