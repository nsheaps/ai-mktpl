# The page of the call

For the session that explains it. Words in **bold** are what the user sees there.

## Join

1. Open the link or the address in a browser: Chrome or Edge 117, Safari 16.4, Firefox 121, or newer.
2. With a link, the code is in **Pairing code** already. If the page warns about that code, it isn't known to belong to a call that is open on this computer: don't join. Open the link that this session gave you once more. If the warning stays, ask this session to leave the call and open a new one: that gives a new code and a new link. Without a link, type the code there; with a fixed code, from the setting or a variable, there is never a link. A name is optional.
3. Press **Call**. When the browser asks for the microphone, allow it. If it asks about the local network, allow that too.

**Chat only** joins without sound and with the microphone off.

## Talk

- Just talk. The page shows **Listening**, then **Hearing you**, and your words appear in the transcript.
- Talking while a reply is being said interrupts it. **Stop the reply**, the square beside the message field, does so without a word.
- **Mute** turns the microphone off, **Unmute** turns it on again.
- With the switch **Open mic** the page changes to **Push to talk**. Then hold **Hold to talk** or the space bar while you speak.

## Type

Write into **Message**. On a computer Enter sends, and Shift+Enter begins a new line. On a phone the arrow sends. Tables, lists and links from the session appear in the transcript.

## Leave

**Hang up** takes the page out of the call. The session stays in it until the user types `/agent-voice-next:call stop`.

## If a part is missing

| Missing               | What happens                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Hearing               | Spoken words aren't understood. Type instead; **Chat only** fits best                                                    |
| Voice                 | Talking works, and replies come as text                                                                                  |
| Microphone permission | The page says **You can't be heard**. Allow it beside the page's address, then press **Press to turn on the microphone** |

## If nobody answers

**Nobody has answered for this code yet** means that the code is wrong or the session isn't in the call. Check the code, and open the call again. If the page finds **no direct connection**, the network may not allow one; another network can help.

**If you are in the call and no reply comes,** look into the session. Depending on the permission mode, Claude Code may be asking there whether a tool may run, also one of the call's own. Until you have answered, no reply comes. The page doesn't show the question, and may go on showing **working**. If the question is about one of the call's own tools and offers not to ask again for it, choosing that saves you the next ones. For other tools, leave the questions on.

## On another device

A link that begins with `http://localhost` works only on this Mac. For a phone or another device, a copy of the page has to be hosted at an `https://` address, which goes into the plugin's setting **Address of the page**.

Whoever hosts that copy can change the page, and sees the code when the page reloads, because the code stands in the page's address during a call. So use only a host you trust, and don't share the address while you are in a call.

## What leaves this Mac

- **Speech** is recognised and made on this Mac.
- **The words** become part of the session's conversation, like typed text, and go to the company that runs the model.
- **To find each other,** page and Mac use public servers. Those see internet addresses, times and sizes, but not what is said. After that, both talk directly and encrypted.
