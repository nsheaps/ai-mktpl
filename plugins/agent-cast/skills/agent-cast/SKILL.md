---
name: agent-cast
description: Use when the user wants to find Google Cast devices (Chromecast, TV with Google Cast, Nest display) in the local network, show a picture or a still picture of a web page on one of them, or end what was shown.
---

# Showing something on a Cast device

```bash
"${CLAUDE_PLUGIN_ROOT}/bin/agent-cast" list
"${CLAUDE_PLUGIN_ROOT}/bin/agent-cast" wait --on "<device>" --minutes 10
"${CLAUDE_PLUGIN_ROOT}/bin/agent-cast" show --on "<device>" [--nobody-watching] [--replace "<app>"] <picture file or address of a page>
"${CLAUDE_PLUGIN_ROOT}/bin/agent-cast" stop --on "<device>"
```

- **The user names the device.** If they haven't, run `list`, tell them the names of the screens, and ask. Never choose one yourself: others may be watching.
- `<device>` is the whole name or the address from `list`. Speakers have no screen.
- **Say a worry when you report the TV, not when the user asks to cast.** `list` and `wait` say what each TV is doing. Pass that on together with the name, for example: "It's there, but it isn't showing its Cast screen, so somebody may be watching something else."
- **If the user then asks for something on that TV, do it at once** and don't ask again: add `--nobody-watching`, and `--replace "<app>"` if you told them that this app is running. Never add either without such a request. Tell them afterwards what the command says about before.
- **The device isn't there yet?** Run `wait` in the background instead of repeating `list`. A sleeping TV has to be turned on with its remote.
- **A busy device is refused.** If an app is running that you haven't told the user of, say which one. Add `--replace "<app>"` only if they still want it.
- Pictures are PNG, JPEG, GIF or WebP files. A page becomes a still picture, taken with nobody signed in. It doesn't change any more: **live pages can't be shown yet.**
- Addresses with a code, key or sign-in, or with anything behind a `#`, are refused, and so are pages that lead to one. Don't work around it, for example with a screenshot of your own. The link of a call is one of these.
- **Before the first time on a TV, or if it is black, asleep or suddenly gone,** read [what we learned on a real TV](references/on-a-real-tv.md).
- **Never say that it can be seen.** The command only knows what the device says. Ask the user what they see.
- `show` goes on as long as the picture is up, at most 12 hours (`--hours`): run it in the background, and end it with `stop`.
- `stop` also says what the TV reports afterwards. Pass that on.
- `stop` ends only what this command has started. Something else has to be ended by the user.
- Names and addresses of devices are private: keep them out of repositories, issues and outside services.

An exit code of 2 means that nothing was done, and the sentence says why. If macOS asks for a permission, that is the user's decision.
