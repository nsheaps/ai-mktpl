# What agent-comms uses from others

Messages between sessions need only [Bun](https://bun.sh) (MIT), 1.4.0 or later, which you install yourself.

Calls need these four npm packages. They aren't part of the plugin: the setup of agent-voice fetches them after a yes, 10 MB in all. The exact versions and checksums are in [link/bun.lock](link/bun.lock).

| Package                                                             | Version | Licence    | What for                                           |
| ------------------------------------------------------------------- | ------- | ---------- | -------------------------------------------------- |
| [node-datachannel](https://github.com/murat-dogan/node-datachannel) | 0.33.7  | MPL 2.0    | The direct connection to the browser               |
| `@node-datachannel/darwin-arm64`                                    | 0.33.7  | MPL 2.0    | Its compiled part for Macs with an Apple chip      |
| [detect-libc](https://github.com/lovell/detect-libc)                | 2.1.2   | Apache 2.0 | Used by node-datachannel to find its compiled part |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes)          | 2.5.1   | MIT        | Keys from the code                                 |

- **The compiled part is signed only "ad hoc",** so macOS can't tell who made it. The checksum shows that it is the published file, not what is in it.
- None of the four has a script that runs at the installation, and the setup would not run one.
