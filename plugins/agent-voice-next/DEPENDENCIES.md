# What agent-voice uses from others

Nothing here is part of the plugin, except the word list. You install the programs yourself. [The setup](skills/setup/SKILL.md) fetches packages and models after a yes, and keeps each only if its checksum is right. A model that is already there is only compared by its size.

## Programs

| Program                                                | Version                   | Licence | What for                      |
| ------------------------------------------------------ | ------------------------- | ------- | ----------------------------- |
| [Bun](https://bun.sh)                                  | 1.4.0 or later            | MIT     | Runs the plugin               |
| [Ollama](https://ollama.com)                           | 0.40.9 or later           | MIT     | Runs the voice                |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | any with `whisper-server` | MIT     | Only if you switch on Whisper |

## Packages for hearing

From npm, 13 MB in all. The exact versions and checksums are in [speech/bun.lock](speech/bun.lock). The packages for the connection are in [agent-comms](../agent-comms/DEPENDENCIES.md).

| Package                              | Version | Licence | What for                                      |
| ------------------------------------ | ------- | ------- | --------------------------------------------- |
| `transcribe-cpp`                     | 0.6.0   | MIT     | Runs the model for hearing                    |
| `@transcribe-cpp/darwin-arm64-metal` | 0.6.0   | MIT     | Its compiled part for Macs with an Apple chip |
| [koffi](https://koffi.dev)           | 3.5.1   | MIT     | Lets it call the compiled part                |
| `@koromix/koffi-darwin-arm64`        | 3.5.1   | MIT     | The compiled part of koffi                    |

- **The compiled parts are signed only "ad hoc",** so macOS can't tell who made them. The checksum shows that they are the published files, not what is in them.
- **`koffi` has an install script. It never runs:** the setup installs with `--ignore-scripts`.

## Models

| Model                                                                                                                                                     | Size              | Licence                                                                                                             | From                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------- |
| [Parakeet Unified EN 0.6B](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf), Q8_0: hearing                                            | 731,357,568 bytes | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/) | Hugging Face          |
| [phonon](https://ollama.com/library/phonon), 31M English: the voice                                                                                       | 112,906,867 bytes | Apache 2.0. Other sizes and languages of phonon have another licence, and the setup doesn't fetch them              | Ollama                |
| [Whisper small.en](https://huggingface.co/ggerganov/whisper.cpp): hearing, only if you switch it on                                                       | 487,614,201 bytes | MIT                                                                                                                 | Hugging Face          |
| [Nemotron 3.5 ASR Streaming 0.6B](https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf), Q8_0: Vietnamese, only if you switch it on | 751,094,240 bytes | [OpenMDW 1.1](https://openmdw.ai/license/1-1/)                                                                      | Hugging Face, by hand |

SHA-256:

| Model            | Checksum                                                           |
| ---------------- | ------------------------------------------------------------------ |
| Parakeet         | `4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795` |
| phonon           | One for each file, in [phonon.json](skills/setup/phonon.json)      |
| Whisper small.en | `c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d` |
| Nemotron         | `b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c` |

The Mac's own voices are part of macOS. Their licence covers only personal use, so they are off.

## Word list

`session/words.txt`, for new codes, is a shortened form of the [large word list of the EFF](https://www.eff.org/dice), [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/): longer words are left out.
