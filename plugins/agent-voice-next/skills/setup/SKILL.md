---
name: setup
description: Set up the voice call on this Mac step by step. See what is missing, fetch it after a yes, try the speech, open a call and explain the page.
disable-model-invocation: true
---

The user has typed this command, perhaps right after installing the plugin. Go through the steps in order, one at a time, with a sentence or two for each. Skip what is done already. Only the script in step 3 fetches anything.

## 1. Look

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/setup/setup.sh"
```

It only looks, and fetches nothing. If all is there, go on with step 4.

## 2. Say what is missing

- For each missing part: what it is for, its size, its licence and its exact source, as the script prints them.
- Only `link` is needed. `speech` and `model` are for hearing, `voice` is for spoken replies. Without them the call works with typed words, and replies come as text. Mention `whisper` only if the user asks for it.
- The npm packages come from the registry that is set on this Mac. The model always comes from Hugging Face and the voice from Ollama, unless the user has the files already.
- If something is missing that the script can't bring, such as Bun, Ollama or a newer Claude Code, give its line as it stands. Don't install it yourself.
- If Bun is too old and can't be updated, a newer one can lie beside it. The user puts its whole path into the variable `AGENT_COMMS_BUN` in the environment that Claude Code is started from, and starts a new session.

## 3. Fetch, only after a clear yes

Ask which parts to fetch, and whether to use another registry or files that are already on the disk. Wait for the answer. A yes counts only for the parts it names; without one, fetch nothing.

Run each command by itself, as it stands here, with only the parts that the user said yes to. First the packages:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/setup/setup.sh" get link speech
```

Then the model and the voice. That takes minutes, so run it in the background and wait until it has ended:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/setup/setup.sh" get model voice
```

If the user named another registry, add `--registry <address>` to the first. If the files are already on the disk, add `--from <folder>` to either.

**If a checksum is wrong, or the computer, the network or a rule refuses, say so and stop.** Don't try another source, another tool or a setting to get around it. What to do next is up to the user.

**If it says that this Mac didn't let the packages run,** they are right, but whoever manages this Mac decides about that. Fetching again doesn't help.

If the user doesn't want the model or the voice, say so to the script, with only the parts they don't want. Otherwise each new session reminds them that the setup isn't complete:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/setup/setup.sh" without model voice
```

Then run the command of step 1 again, to see what is there now. If `link` is still missing, stop here: no call can be opened.

## 4. Try the speech, without a sound

Leave this step out if neither the voice nor hearing is there. Otherwise:

```bash
bash "${CLAUDE_PLUGIN_ROOT}/skills/setup/setup.sh" try
```

The voice says a sentence into a file, hearing reads it, and the file is deleted. Nothing is played. It can take a minute.

Pass on its last line. If it begins with `STOP`, the call still works with typed words.

## 5. Open the call

First tell the user: depending on the permission mode, Claude Code may ask before a tool runs, also before the call's own tools. The question stands here in the session, not on the page, and as long as it is open, no reply comes in the call. How to answer it is up to the user: recommend no mode, and no rule for other tools. If the question is about one of the call's own tools and offers not to ask again for it, say that choosing this saves the user the next ones.

Use the tool `call_open` of the MCP server `agent-voice-call`, without a code. If it isn't in your list, load it with ToolSearch. If there is no such tool, ask the user to type `/mcp reconnect all`.

Pass on, here in the chat, what the tool says about the page and the code, and add nothing of your own:

- **One link with the code in it:** give it as it is. The page then comes from this Mac.
- **Address and code apart:** give them apart, and never make one link of them. Either the page comes from a server, which would see the code, or the code is a fixed one, which would then stand in the chat, and that is kept on disk. A fixed code isn't shown: say which one the tool means, and don't look it up.
- **No address:** say what the tool says about that. Don't make one up.

## 6. Explain the page

Read [page.md](page.md), and tell the user in a few sentences how to join, talk, type, mute and leave. If hearing or the voice is missing, say what that means. Keep the rest for questions.

If the user wants to use a phone or another device, tell them what stands there under "On another device".

At the end, say in one or two sentences what works now, and that `/agent-voice-next:call` opens the call next time.
