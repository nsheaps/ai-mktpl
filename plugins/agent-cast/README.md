# agent-cast

Finds Google Cast devices (Chromecast, TVs with Google Cast, Nest displays) in the local network and shows a picture, or a still picture of a web page, on one of them. Live pages with sound can't be shown yet.

```sh
agent-cast list
agent-cast wait --on "Example TV" --minutes 10
agent-cast show --on "Example TV" picture.png   # goes on until the picture ends
agent-cast show --on "Example TV" https://example.com
agent-cast stop --on "Example TV"
```

## What it needs

- **macOS.** Devices are found with its own `dns-sd`. On other systems searching isn't possible.
- **[Bun](https://bun.sh).** The plugin has no packages of its own.
- **Google Chrome,** only for web pages. `CHROME_PATH` names it if it isn't in `/Applications`.
- **A device in the same network** that this Mac may talk to. Many company and guest networks keep devices apart; then `list` finds none.
- macOS may ask whether the terminal may look for devices in the local network. That is your decision; without it nothing is found.

## Install and remove

```sh
claude plugin marketplace add nsheaps/ai-mktpl
claude plugin install agent-cast@ai-mktpl
claude plugin uninstall agent-cast@ai-mktpl
```

Then ask Claude, for example: "Which TVs can you find?" The skill knows the command. What stays after removing: the folder `.local/state/agent-cast` in your home folder (or in `XDG_STATE_HOME`), with the last picture shown on each device. Delete it by hand.

## What it does and doesn't do

- `list` asks the network who is there, and each screen what it is doing: a Cast app is running, it isn't showing its Cast screen, or it doesn't tell. An app that somebody has opened on the TV itself may not be among what it reports, so "nothing running" doesn't mean that nobody is watching. That is said when a TV is found, not only when something is to be shown. It changes nothing on them, and takes up to 6 seconds for a silent one.
- `wait` searches again and again until the named device is there and answers, for 10 minutes if you name no other time, at most 120. It then asks what the device is doing and says it: the same words as in `list`. It starts and ends nothing on it. Exit code 0: it answers; 1: the time is over; 2: refused, for example because two devices have that name.
- `show` needs the whole name or the address of one device with a screen. If a Cast app is running there, it refuses, unless you name just that app with `--replace "<app>"`. If the TV says that it isn't showing its Cast screen, it refuses, unless you add `--nobody-watching`. TVs with Cast built in may always say that. **When the user asks for something on that TV, add `--nobody-watching` whatever the TV says and whether or not they had heard of it, and `--replace` for an app that they were told of.** `--replace` knows an app only by its name or ID: if somebody has started the same one anew since then, it counts as known. Any other app that has begun since then still stops it. It can only know what the device tells: an app that somebody has opened on a TV with Google TV itself may not be among it. If somebody starts something in the moment between that check and the picture, it is ended, and `show` says so when the device reports it. It also says if the TV hadn't been showing its Cast screen.
- `stop` ends only what `show` has started, and only while the device still shows it. It recognises the picture by its random address, or by the number that the receiver has given it. If the device says neither, or is just loading something that it doesn't name, `show` and `stop` leave it alone and say so. For that, `shown.json` in its state folder keeps the last session per device.
- **`show` goes on as long as the picture is up,** because a TV may fetch it more than once: a real one asked twice within a second. It says "Shown" once the device reports that, and otherwise what the device says. Whether it can be seen, only somebody who looks can tell. It ends after 12 hours at the latest, or `--hours` 1 to 168. If the connection breaks, it goes on serving and connects anew; it gives up when the TV hasn't answered for 5 minutes. The picture may then still be there, and `stop` ends it if the device then says that it is ours.
- Pictures are PNG, JPEG, GIF or WebP files of at most 20 MB. Google's receiver shows them at up to 1280x720.
- A page becomes a still picture of 1280x720, the size Google's receiver shows. Chrome takes it with an empty profile that is deleted afterwards, so you are signed in nowhere.
- While its picture is taken, a page is meant to reach the internet, but **not this Mac or the home network**. Its traffic goes through a small filter in `src/filter.ts`, and Chrome is told to use no other way. With Chrome 159 it was tried with pages on one Mac: neither loading something nor WebRTC got around it, and without our option WebRTC did. A new version of Chrome may behave differently; `tests/real-chrome.test.ts` tries it again when asked to. The one exception is the address that you have named yourself, for example `http://127.0.0.1:8000`. The number behind its name is looked up once, so the owner of a page can't point the name at your network later. Other hosts that exist only on IPv6 aren't reached.
- Refused are addresses with a sign-in, code or key, with anything behind a `#`, and the page of a call. Every address to which the page leads until its picture is taken is checked the same way. This may refuse harmless pages, too. Only the page itself is checked, not the frames inside it: a frame could show the page of a call or have a code in its address, and would be in the picture.
- Ctrl-C ends what it has started, on the device and on the Mac. A second Ctrl-C ends it at once, without cleaning up.

## For other programs: `open`

For programs that keep a page on one device, such as Agent Canvas. It goes on until its input ends, and speaks in lines of JSON.

```sh
agent-cast open --on "Example TV" --app <receiver id>       # our own receiver runs on the device
agent-cast open --on "Example TV" http://127.0.0.1:<port>/  # Chrome mirrors a page of this Mac
```

- `--replace "<app>"` and `--nobody-watching` count as with `show`.
- **A sleeping TV can't be woken from here.** It has to be turned on with its remote.
- It ends only what it has started: the receiver with the session it was given, or its own Chrome, which has an empty profile that is deleted afterwards. If a receiver is left over because this command was killed, `stop` ends it.
- Mirroring needs Google Chrome, and Chrome then searches the home network for devices. Only pages that a program on this Mac serves are allowed, because nothing filters what such a page reaches.

## What others can see

- **The picture is open to the home network as long as it is shown, at most 12 hours unless you set `--hours`.** The device fetches it from this Mac over plain http. The Mac listens for this one picture at a random address, and answers only the device's address. Someone in the same network who listens in or takes the device's address could still see it. Don't show anything secret.
- **What Google learns is unknown.** The device shows the picture with Google's own receiver, a page from Google. It gets the picture's address in the home network. We found nothing on what it reports to Google.
- The device's certificate isn't checked, because each device makes its own. Another machine in the network could pose as the device.
- Codes and keys are recognised by names such as `code` or `token` and by long mixed values, but **not in the path** of an address.
- Two moments can't be closed. If somebody starts something between the check and the picture, it is ended. If somebody starts Google's receiver from another app in the same moment and hasn't loaded anything into it yet, `show` takes it for its own and may end it.
- If Google's receiver starts but won't say what it has loaded, `show` fails and leaves it on the screen, because it can't tell whose it is. `stop` ends it once it answers again.
- If `show` is interrupted while the picture is still loading, and the device doesn't name it, the picture stays.
- If somebody puts something into the queue of our picture and the device doesn't name it, `show` may take it for ours and end it. Whether such an entry gets a number of its own isn't documented.

## What isn't tried

**The tests only use stand-ins for the device.** On one real TV a picture was seen, with this connection code and a server that stayed up, but not yet with `show` as it is now. `open` was only tried with stand-ins. Other TVs, Chromecasts and Nest displays may behave differently. Linux and Windows aren't tried at all; searching needs `dns-sd`, which comes with macOS.

To try it on yours (about 7 minutes), you need a TV that is on and shows nothing, and a photo as JPEG or PNG. Photos from an iPhone are often HEIC, which is refused; Preview can export them as JPEG. In Terminal, with the plugin's folder in place of `<folder>`:

```sh
alias agent-cast=<folder>/bin/agent-cast
```

1. `agent-cast list`. Is the TV there, as `screen`? If macOS asks about the local network, allow it if you agree.
2. `agent-cast show --on "<TV>" <photo>`. Does the photo appear? If macOS asks about incoming connections, that is the TV fetching the photo; allow it if you agree, and repeat the command.
3. In a second window: `agent-cast show --on "<TV>" https://example.com`. Does the page take the photo's place, and can you read it from the sofa?
4. In a third window: `agent-cast stop --on "<TV>"`. Is the TV back at its idle screen?
5. Start something from your phone, then repeat steps 2 and 4. Both must leave it alone.
6. End the phone's, switch the TV to another input, and repeat step 2. Does it say that the TV may be in use? If the photo appears instead, note that.
7. Switch back, repeat step 2 and leave the photo there. Look now and then, and note when it goes: how long it stays is not documented. Then step 4.

## Tests

```sh
cd plugins/agent-cast && bun test
```

They stay on this Mac and use no screen or sound. Stand-ins take the place of the device and of Chrome.

Only `tests/real-chrome.test.ts` starts the real Chrome, without a window and with its search for Cast devices turned off. It is skipped unless you ask for it, because Chrome itself may use the network. WebRTC is apart: if its option failed, Chrome could announce this Mac in the home network. So those two run through `tests/quiet-chrome.sh`, which turns the announcing off.

```sh
AGENT_CAST_REAL_CHROME=1 bun test tests/real-chrome.test.ts --timeout=60000
AGENT_CAST_REAL_CHROME=webrtc bun test tests/real-chrome.test.ts --timeout=60000
AGENT_CAST_REAL_CHROME=webrtc-without bun test tests/real-chrome.test.ts --timeout=60000   # the counter-check: without our option it does get out
```

## Licence

PolyForm Internal Use License 1.0.0, see [LICENSE](LICENSE).
