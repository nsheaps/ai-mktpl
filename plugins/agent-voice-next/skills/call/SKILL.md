---
name: call
description: Open the voice call of this session for the page, or leave it with "stop".
argument-hint: "[code] | stop"
disable-model-invocation: true
---

The user has typed this command. What they typed behind it: "$ARGUMENTS"

- **Nothing, or only a word that begins with a dollar sign:** open the call with the tool `call_open` of the MCP server `agent-voice-call`, without a code. If it says that a new code was made, give the user that code here in the chat, and with it what the tool says about the page. If the tool gives one link with the code in it, pass on that link as it is. Never make such a link yourself: with any other address, and with a fixed code, address and code stay apart. A fixed code is one from the user's variable or setting: say which one the tool means, but never look it up or show it.
- **Whatever asks to leave,** as one word (stop, off, end, close, leave) or in a sentence, in any language: leave the call with `call_end`.
- **What looks like a code:** words with digits in them, such as `blue5-fox3-six7` or `blue5 fox3 six7`, or one piece of letters and digits. Open the call with `call_open` and exactly that as `code`. Pass on what the tool says about the page. Don't repeat the code in your answer.
- **Anything else:** do nothing yet. Ask here in the chat what is meant, and never use it as a code. Words without digits are easy to guess.

If the tool is not in your list, load it first with ToolSearch. If there is no such tool, tell the user to type `/mcp reconnect all`.

Say in one sentence here in the chat how it went. Say nothing aloud in the call because of this command.
