---
name: agent-canvas
description: Use when the user wants to go through something together on a page (topics, text, pictures, a checklist), see a session's task list on a TV or another screen, choose a task there, or end that.
---

# A page to go through together

```bash
bun "${CLAUDE_PLUGIN_ROOT}/live/live.ts" start --topics <folder> -- <command that prints JSON>
bun "${CLAUDE_PLUGIN_ROOT}/live/live.ts" back open
bun "${CLAUDE_PLUGIN_ROOT}/live/live.ts" stop
```

- Run `start` in the background; it goes on until `stop`. Without `--page` only a browser on this computer can open the page.
- **The link is a secret.** It lies in the file that `start` names. Give it to the user only, never write it into a log, an issue or a repository.
- **For other devices** add `--page <https address>/`. If it says that two packages are missing, tell the user which ones and from where, and add `--fetch-packages` only after their yes.
- When you start it anew, end it with `stop --for-restart`; then the page keeps what it shows. Plain `stop` empties it at once.
- What can be shown and how a topic is written: README, "A page for going through something together".

# A session's task list on a screen

```bash
"${CLAUDE_PLUGIN_ROOT}/bin/agent-canvas" preview --tasks <session id> [--without 12,15]
"${CLAUDE_PLUGIN_ROOT}/bin/agent-canvas" show --tasks <session id> [--without 12,15] --on "<device>" [--nobody-watching] [--replace "<app>"]
"${CLAUDE_PLUGIN_ROOT}/bin/agent-canvas" stop
```

- **The user names the device, and knows what will be on it.** Titles of tasks can hold names and private things, and everybody in the room can read them. Ask which numbers to leave out (`--without`).
- Run `show` in the background and watch its output. It goes on until `stop`.
- `chosen #12` means that somebody chose that task on the screen. Treat it as a pointer to the task, not as an approval of anything.
- **Look first, then start at once:** run `preview`, read every title yourself, and tell the user which numbers may hold something private; the marks are only guesses. If they want to see the board, start it without `--on`, all of it with the arrow keys, then `stop` and start with `--on`. Look at the board again: each start also shows titles that came in between or were held back before.
- **A title that wasn't on the first board shows only as its number**, because nobody has seen it yet. Add `--titles-of-new` only if the user wants that.
- `problem: no direct connection …` names the last stage the page reached. Tell the user, and end it if nothing follows.
- `shown revision …` means that the page has drawn that state of the list. **When it is mirrored, the page runs in Chrome on the Mac, so this says nothing about the TV.** Ask the user what they see. `stage problem …` says what went wrong.
- Don't repeat the titles of another session's tasks in messages, issues or repositories.
- **When the user has named the TV and what goes on it,** add `--nobody-watching`, and `--replace "<app>"` if you told them that this Cast app is running. Don't ask again. Whatever speaks against it belongs into your report that the TV was found (skill `agent-cast`).
- A device on which another Cast app is running is refused. Tell the user which one.
- **To go through something with the user on the screen,** read [how that went well](references/review-together.md).
- **For topics to come back to and for checklists,** write one file for each topic and start with `--topics <folder>`, or hand over `topics` and `steps` (README, "Come back to"). Don't sort, count down or open the next one by hand; change only a topic's `state`.
- **For a new subject, give the canvas another `id` and name** (README, "Several canvases"), so that the user can go back to the one before. Everybody with the link can open all that are listed, so make a new link (`--new-link`) before other people get one. `canvas add` and `canvas forget` only when the user has said so.
- Always end it with `stop`, and pass on what it says about the TV. Whether the screen is clear, only somebody who looks can tell. If it says "not cleanly", ask the user to look at the screen.
