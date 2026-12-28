# The link

How the page joins a call with the code. Which servers it uses and what they see is in [WHAT-IT-DOES.md](../WHAT-IT-DOES.md#connections).

| Folder     | Runs in  | What it does                                                         |
| ---------- | -------- | -------------------------------------------------------------------- |
| `browser/` | the page | `createLink({ page })` with `connect`, `send`, `on`, `close`         |
| `mac/`     | Bun      | Waits for pages, and passes what they send to the background program |
| `common/`  | both     | Keys from the code, the meeting point (MQTT), large frames in pieces |

## How a call is connected

1. **Keys.** Both sides make a topic and a key from the code, with scrypt (128 MiB). The code itself is never sent.
2. **Meeting.** The page sends a sealed offer to that topic on both brokers, and the Mac answers there.
3. **Direct.** From then on everything goes directly between the two, over WebRTC. The brokers are only needed to connect.

An offer counts once and for five minutes, so a recorded one that is sent again connects nobody. After the five minutes the Mac answers it with a short sealed refusal. If the clocks of the two sides differ by more than that, the page says so.

## When something breaks

- **The connection:** either side takes it for lost after 15 seconds without a sign of life. The page begins a second one beside it after 8, or after 2.5 when the network has changed or the page is in front again. It keeps the first if that one gives a sign before the Mac has answered.
- **A try that doesn't open:** after 4 seconds the next begins beside it, at most three at a time. The page goes on trying, less often while it is hidden.
- **A broker:** both sides ask for a sign of life and connect anew after 4 seconds without one. Each also sends a text to a random topic of its own, to notice a broker that no longer delivers. If two in a row are lost, it connects anew.

| The page is told                     | It means                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `searching`                          | Nobody has answered for this code                                           |
| `searching` with `no-meeting-point`  | No broker could be reached for 5 seconds                                    |
| `failed` with `no-direct-connection` | A session has answered, but three tries for a direct connection have failed |
| `refused` with `clock`               | The clocks differ by more than five minutes                                 |
| `refused` with `replaced`            | A newer page with the same id, such as a copied tab, has taken its place    |

`log/link.log` in the data folder has a line for each offer and what became of it, without code, name, id or address.

## Settings

`AGENT_COMMS_BROKERS` and `AGENT_COMMS_STUN`, each a list with commas, for the Mac. In the page: `createLink({ page, brokers, stun })`. Both sides need at least one broker in common.

## Packages

**The link never installs anything.** The setup of agent-voice puts its [packages](../DEPENDENCIES.md) into `packages/link-<hash>/` in the data folder; the hash is that of `package.json` and `bun.lock`. A complete `node_modules` in this folder goes before that.

If packages are missing, have the wrong version or can't be loaded, the link ends with 78 and a line that names them, and the call isn't opened. To check without starting anything:

```bash
bun --no-install mac/main.ts --check # 0: all is there, 78: something is missing
```
