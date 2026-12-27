# Speech

Spoken words to text and text to sound, on this Mac. One program for all sessions; the background program of agent-comms starts it with the first call.

|       | Used                                   | Only if you choose it                                          |
| ----- | -------------------------------------- | -------------------------------------------------------------- |
| Words | Parakeet Unified, in transcribe-cpp    | Whisper small.en, in `whisper-server`; Nemotron for Vietnamese |
| Voice | Imogen, in the model phonon, in Ollama | A voice of the Mac, with `say`                                 |

Sizes, licences and checksums are in [DEPENDENCIES.md](../DEPENDENCIES.md). Models are read where they are and never changed. Ollama and `whisper-server` run as children of this program and end with it. They are never asked through a proxy, even if one is set. By hand, the first sentence may take up to 2 minutes, because Ollama has to start; in a call it is 5 seconds, and then the reply stays text.

**Speech never downloads anything.** Until the setup has brought what is missing, the page says what that is, and typing goes on. Speech finds packages, Parakeet and the voice without a restart.

## Settings

`speech.json` in the data folder, every field optional. It counts from the next start of speech. These are the values without it:

```json
{
  "engine": "parakeet",
  "fallback": "none",
  "language": "en",
  "voices": { "default": "phonon:Imogen", "second": "phonon:Imogen" },
  "spare": "phonon:Imogen",
  "macVoices": false,
  "least": 0.003
}
```

| Field       | What for                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`    | `whisper` uses Whisper alone                                                                                                                                                           |
| `fallback`  | `whisper` lets Whisper step in if Parakeet can't be used, with a note on the page. Otherwise the page says why there is no hearing                                                     |
| `language`  | `auto` also understands Vietnamese, see below                                                                                                                                          |
| `models`    | Other places for the files: `parakeet`, `whisper`, `nemotron`. Usually they are in `models/` in the data folder                                                                        |
| `voices`    | Names for voices, as `phonon:<name>` or `mac:<name>`                                                                                                                                   |
| `spare`     | Speaks if the voice that was asked for can't                                                                                                                                           |
| `macVoices` | `true` allows the Mac's own voices. If the file is wrong or can't be read they stay off, and so does Whisper. If no voice can speak, replies come as text, with the reason on the page |
| `least`     | Loudness from 0 to 1 below which everything is silence                                                                                                                                 |

If you put a model there by hand, copy it beside its place first and rename it at the end. Speech looks again every few seconds and would take half a file.

## Vietnamese

With `"language": "auto"`, Nemotron listens beside Parakeet, and its text counts only if it is Vietnamese. While a reply plays, only English is understood. If the model is missing or fails, English goes on and the page says so. With `"engine": "whisper"` the setting does nothing.

- **The model:** the setup doesn't fetch it. Put `nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf` into `models/` in the data folder. It counts from the next start of speech.
- **Known gaps:** short words on their own, such as "Không", "Có" or "Dạ", often come out wrong. The voice speaks no Vietnamese.

## By hand

In this folder. Nothing is ever played; sound is 16 kHz, mono, 16 bit.

```bash
bun --no-install cli.ts say --out hello.wav "Hello there."
bun --no-install cli.ts hear hello.wav                    # words; --json for more
some-program | bun --no-install cli.ts hear --json -      # sound while it comes
bun --no-install cli.ts say --raw "Hello." | some-program # sound while it is made
```

`--no-install` matters: Bun by itself fetches packages that it doesn't find.
