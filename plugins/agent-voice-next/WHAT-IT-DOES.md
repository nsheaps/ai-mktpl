# What agent-voice does

The connection to the page and the background program are in [agent-comms](../agent-comms/WHAT-IT-DOES.md).

## What runs

Everything runs in your account, without administrator rights. Nothing starts when you log in.

| Program                                  | When                                                  | What for                                                                      |
| ---------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| A tool server, a watcher and short hooks | With each session                                     | The call's tools, your words to the session, its state and tasks for the page |
| Speech, `speech/main.ts`                 | From the first call until the background program ends | Hearing and voice                                                             |
| An `ollama serve` of its own             | With speech, if Ollama and the voice are there        | Runs the voice                                                                |

- `hooks/context-used.ts` is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): a function that Claude Code itself calls. It reads how full the session's context is, for a line on the page, and sends no request. The size shown can be larger than what the session may use.
- Speech and Ollama get only the names from [session/env.ts](session/env.ts), not the session's whole environment.

**Off unless you choose them** in [speech.json](speech/README.md#settings): Whisper as a second recogniser, the Mac's own voices, and Vietnamese as a second language.

## Connections

**Sound never leaves your Mac, except to the page of your call.** Speech, once set up, asks no server for anything. The Ollama that it starts runs with `OLLAMA_NO_CLOUD=1`, since otherwise it asks ollama.com for lists of models. It listens at 127.0.0.1 on a free port, where every account on this Mac could reach it.

Only the setup fetches something, and only the parts you say yes to:

| From                                                                         | What                         |
| ---------------------------------------------------------------------------- | ---------------------------- |
| `registry.npmjs.org`, or the registry that is set for npm or Bun on this Mac | The packages of both plugins |
| `huggingface.co`                                                             | The model for hearing        |
| `registry.ollama.ai`                                                         | The voice                    |

Hugging Face can send the download on to a server for large files. Each file is kept only if its checksum is right. With `--from <folder>` the setup takes the files from the disk instead.

Two more, not from these programs:

- **The session itself:** your words become part of its conversation, like typed text, and go to the company that runs the model.
- **The call:** see [the connections of agent-comms](../agent-comms/WHAT-IT-DOES.md#connections).

## Who can do what

**Whoever has the code is in the call, and their words count as yours.** They can ask the session for everything it may do on this Mac. So give the code to nobody, and leave Claude Code's questions for permission on.

## Limits

- **Words can be misheard.** The session is told to ask back before something that can't be undone. That is an instruction to the model, not a lock.
- **A television or another person** near the microphone can be taken for you.
- **English only,** unless you switch on Vietnamese. The voice speaks English.
- **A page at another address:** whoever hosts it can change it, and sees the code when the page is reloaded. With the page from this computer nobody else is involved.
- No proxy and no relay, see [the limits of agent-comms](../agent-comms/WHAT-IT-DOES.md#limits).
