# agent-canvas

Shows what an agent is working on, live on a page. There are two ways:

- **[A page for going through something together](#a-page-for-going-through-something-together)** (`live/live.ts`): a list, text, pictures, and topics that open one after the other. Any browser on this computer shows it, and other devices do if you want that.
- **[A session's task list on a TV](#a-sessions-task-list-on-a-tv)** (`agent-canvas`): tells the session which task was chosen there. A proof of concept.

## What it needs

- [Bun](https://bun.sh). **Tried on macOS only,** not on Linux or Windows. Drawings (SVG) and pictures over about 700 KB need macOS, because its `sips` changes them.
- **Nothing else for a page on this computer.** It connects to nothing outside of it, except for the pictures that you name.
- **For other devices, two packages from npm:** node-datachannel 0.33.7 (MPL-2.0, with detect-libc 2.1.2, Apache-2.0) and @noble/hashes 2.5.1 (MIT), about 10 MB. Fetching them needs Bun 1.4 or later; the page on this computer also runs with 1.3. They are fetched only with `--fetch-packages`, once, into `~/.local/share/agent-canvas/packages`. Delete that folder to remove them.
- **For other devices, servers of others, too.** The program and the page find each other through `broker.emqx.io` and `broker.hivemq.com`, and learn how to reach each other from `stun.cloudflare.com` and `stun.l.google.com`. These see the IP addresses, and when somebody connects. The brokers also pass on a few messages, which are encrypted; what is shown goes directly between the two. `AGENT_COMMS_BROKERS` and `AGENT_COMMS_STUN`, each a list with commas, name others for the program. **The public page always uses the four above,** so with other brokers the two don't find each other, unless you change `agent-comms/link/common/meeting.ts` and build the page anew.
- **For a TV:** the plugin [agent-cast](../agent-cast/README.md), macOS, the same two packages, and Google Chrome for a TV without a receiver of our own.

What it remembers lies in `~/.local/state/agent-canvas`: the room's code, a key and the link.

## A page for going through something together

`live/` shows what a command prints as JSON: a list with the current item, the text beside it, pictures, a list to come back to, and a countdown. [`live/example.json`](live/example.json) is a made-up example.

```sh
bun live/live.ts start -- <command that prints JSON>                                  # only for this computer
bun live/live.ts start --page <https address>/ --fetch-packages -- <command ...>      # for other devices, too
bun live/live.ts stop [--for-restart]
```

**Only for this computer** is the way without `--page`: the program serves the page itself at `127.0.0.1`. No other device reaches it. Whoever else uses this computer needs the link, too. **If others use the same computer:** the port stays the same, so after `stop` another program could take it, and a page that is still open would send it the room's code when it tries again. Close the page then.

**For other devices,** the page lies on any static host, once and for all: `bun live/build.ts <folder>` writes its files. It holds nothing of yours. `--page` names its address.

- **The page itself is empty.** Everything it shows comes over the connection; with `--page` that is the link of Agent Comms, found at a public meeting point and encrypted between page and Mac. The command runs once a second, and only what has changed is sent.
- **The link is the secret.** It holds the room's code and the program's public key behind the `#`, which no web server gets. The program writes it to `~/.local/state/agent-canvas/live/link.txt` and never says it. Whoever has it sees everything. It stays in the address bar, so that you can copy it or send the page to another device of yours; so the browser's history has it, too, and a picture of the whole window shows it. It only allows watching, and stays valid after `stop` until `--new-link` makes a new one.
- **Only the program can show something.** It signs each message for one connection, with a rising number. Another visitor with the same link can only watch.
- **Text is shown as text, pictures only as pixels.** Allowed are PNG, JPEG, GIF and WebP up to 3 MB; an SVG is drawn on the Mac first. One message takes about 700 KB, so the Mac makes larger pictures smaller, as JPEG; see-through parts and movement are lost then. What still doesn't fit is said with a line that begins with `problem:`. The program fetches pictures only from addresses that begin as `--pictures-from` says, and is never led elsewhere.
- **Details about a photo stay on the Mac.** Place, time, device, remarks, previews and colour profiles are taken out of every picture; only the way it's turned stays. A picture whose parts can't be read isn't sent.
- **An entry may have sub-entries** (`subs`: a mark and a text each), indented and without lines between them. **`helpers`** puts a small ball under the name for each running sub-agent, green while it works. Their ids are replaced by numbers before anything is sent.
- **Data that doesn't fit is refused as a whole.** The last good view stays, with a note.

### Several canvases

With `"canvas": {"id": "garden-plan", "name": "Garden plan"}` in the data, the last state of each canvas is kept. Once there are two, their names stand above the view.

- **On the page:** a click shows an older one in its last state, on this device only, until "Back to now". What is new doesn't move it.
- **For everybody:** `live.ts canvas open <id>` shows an older one on all pages, `canvas close` goes back to what the command prints, and so does the command itself once it names another canvas than before. `canvas list` says which there are.
- **They stay on the Mac,** in `~/.local/state/agent-canvas/live/canvases/`, one file each with its pictures, readable only by you. Nothing is deleted by itself. The page lists the latest 50 and says how many more there are.
- **`canvas forget <id>` deletes one for good,** also a broken file of it that was put aside. An agent does that only when the user has said so.
- **Whoever has the link can open all that are listed,** not only the present one. After `--new-link` the list holds only what is shown or opened for everybody from then on; `canvas add <id>` puts an older one into it. So make a new link before other people get one.
- **Without `canvas` in the data nothing is kept.**

### "Come back to": topics that open by themselves

Hand over only what the topics are and what state each has. Order, countdown, opening the next one and ticking off happen by themselves.

```json
{
  "title": "The garden",
  "topics": [
    {
      "id": "pond",
      "title": "How deep should the pond be?",
      "kind": "question",
      "since": "2026-05-04T14:30:00-04:00",
      "state": "open",
      "question": "One metre or two?",
      "text": "## Why\n- Frost goes down far.",
      "pictures": [],
      "steps": [{ "who": "you", "text": "Measure it", "state": "open", "waiting": "the digger" }]
    }
  ]
}
```

- **`state`:** `open`, `waiting` (somebody else has the next move: it's in the list, but never opens by itself), `changing` (the agent is at it), `changed` (it's the user's turn again, to look at it), `approved` (the user is finished with it, the agent isn't) or `done`.
- **Order of the big list:** oldest first. The countdown leads to the first one that's `open` or `changed` and takes ten seconds. Once a topic is `approved`, `done` or `changing`, the list comes back and counts down to the next.
- **The list beside a topic** moves up what is finished: ✅ the last three `done`, 👍 `approved`, a turning circle for `changing`, 👀 `changed`, then the topic itself, then ❓ `open`. In each group the oldest comes first. `waiting` is only in the big list. A topic that's put aside for later isn't handed over at all.
- **While a topic is on the screen, nothing else moves it:** no new topic and no change to another.
- **Other pages:** `start --also "stacks=/path/to/canvas-prs --owner <account>"` gives the canvas a second page; `--also` may be given several times. If there are topics, the list to come back to is a page as well, called `come-back`, without being asked for: the same entries in the same order as in the big list, but it counts nothing down and opens nothing. The titles of all pages stand at the bottom right. **A tap, a click, or Tab and Enter on one switches that page alone:** other pages and the TV stay where they are, and the program isn't told. **By name it's for all pages at once:** `live.ts back show stacks` when the user asks for it, and `back close`, `back open` or `back show <topic>` for the way back. Whatever came last counts, the tap or the name, and it stays, also through a newer version of the page. New data, a countdown or a topic that opens by itself change nothing about it; only the first name changes to what you show. The name, the state and the small balls are the same on every page. Each of these commands runs every ten seconds, everybody with the link gets what it prints even if nobody has chosen it, and pictures in it aren't shown. A topic with the same name goes first.
- **Commands for the running program:** `live.ts back open`, `show <id>`, `order oldest|newest|kind`, `hold`, `go`, `countdown on|off`, `close`.
- **By voice:** `start --heard <program>` names a program without arguments that prints the last things the user said, one in each line. Then "hang on" stops the countdown, "go on" starts it again, "sort by newest first" changes the order, and "don't move on by yourself" turns the countdown off until "go on". "Hang on" also ends once a topic is finished. Only new lines count, and of the ones before only the last, if it's corrected. They are neither kept nor shown nor sent.
- **Never empty:** whoever is connected reads "You're connected. Nothing is being shown right now." when there is no view, no topic, or the command gives nothing. Topics from a folder are shown even while the command fails.
- **Everything fits on one screen, without scrolling:** the text is as large as fits, and gets smaller until all of it is in view, down to 12 pixels, or 18 on a screen that is 1920 wide. A long text beside the list goes into two columns, and a long list to come back to gets closer lines. In a tall window, such as on a phone, the list above gets lower. What doesn't fit even then scrolls, and the program says so, once for each text and at most every three minutes: `too long: what is shown now doesn't fit on a screen of 390x844 …`. Then it has to be shortened, and once all of it can be seen on that screen, the program says `fits again: …`. Anybody with the link can cause that line, but of what a page sends only the size is taken. A phone on its side has too little room for most texts and isn't reported. A window that is made smaller is only reported with the next change.
- **The screen stays on** while the page can be seen, with the browser's [Screen Wake Lock](https://www.w3.org/TR/screen-wake-lock/): [Chrome and Edge from 85, Firefox from 126, Safari from 16.4](https://caniuse.com/wake-lock). When the page is hidden, the browser ends that, and the page asks again once it's back, or with the next tap or key. A browser may refuse, for example to save power; then the page says for a moment that the screen may turn off. **A computer whose screen stays on doesn't lock itself either,** so whoever leaves it with the canvas in view leaves it open, and a phone's battery runs down. Close or hide the page then. Not tried: a TV's own browser, a phone, and an iPhone before iOS 18.4, where the sources disagree.
- **The last view stays while something starts anew:** the program or the page. "Refreshing…" slides down from the top until something new has come. After 30 seconds without anything new the page is emptied and says how it is. Only when the connection breaks off without a goodbye does the last view stay, with "This is the last state". `stop` empties every page at once; `stop --for-restart`, and a program that ends in another way, leaves the pages those 30 seconds. For a reload the page keeps the text and pictures of the view in this tab (`sessionStorage`), and takes them out when it's back; older than a minute, they don't count. If you go elsewhere in the same tab instead, they stay until the tab is closed. A browser that restores tabs may write them to disk, and other pages of the same address can read them in that tab.
- **A newer page appears by itself, in full screen too:** an open page looks every ten seconds, and at once when something comes that it can't show. It puts the new program and styles in the place of the old ones, so the full screen and an opened number stay. If the new one can't start, the old one goes on. Only when `live/index.html` itself has changed does the whole page load anew, at most every ten minutes, and that ends the full screen. Going back to the version before works the same way, but takes about a minute, because the old and the new one may come in turns while a version is being put online. When it's urgent, change a comment in `live/view.css` of the older one before you put it online: then it counts as a new version and is taken at the next look. For all this the page asks its own address, so whoever serves it, such as GitHub, sees a request every ten seconds while somebody has it open.
- **A compact list:** `"kind": "progress"` is for a screen that nobody scrolls, such as a TV. Each entry has `icon`, `id`, `text` and `sub`, one short line below it or a list of them, each cut off rather than wrapped. One line or several, they always look alike: a little indented, without a bullet. **How long ago something last changed** stands behind it, small and gray, in one short form such as `49m`, `2h13m` or `1d23h46m`, and the page keeps counting. **With `"icon": "spin"` it becomes a pill once nothing has moved for a while:** yellow after more than 10 minutes, orange after 15, red after 20. For the time, give `"since": "2026-05-04T14:30:00-04:00"`, a time with its zone, beside an entry's `text`, or `{ "text": "…", "since": "…" }` in place of a line in `sub`. With `"goes": 1` in it, it's the first line to go when there isn't enough room, with 2 the next, and so on; without it, it stays. The circles of `"icon": "spin"` turn one after the other.
- **Nobody has to write that list by hand:** `bin/canvas-list --tasks <folder> --milestones <file.yaml>` makes it from the tasks of a session and prints it. The file has `number` and `name` for each milestone; a task names its own in `metadata.milestone`, by name or number.
  - **A milestone is in progress when one of its tasks is, and upcoming otherwise.** With `done: true`, or once all of its tasks are completed, it's gone.
  - **Below it stand its tasks in progress, with 👤 if it waits for the user (`metadata.blocked_on: "user"`), and the next one (🔜).** The most urgent come first (0️⃣, 1️⃣ … in the subject), then what changed last. A task whose description has numbered steps with 🔨 at the current one shows that step instead of its title, and the step after it, too, if it's the only one in progress.
  - **It names every task in progress, and the page shortens it only when there's no room:** both columns share the whole width if that gives larger letters. If the smallest size that can be read still isn't enough, lines go one by one: first the 🔜 lines, then the third tasks and those after them, then the second ones, each time from the least urgent milestone; those marked 0️⃣ go last. What is hidden is counted in "and 2 more", with the time of the one that has stood still longest. The first task of each milestone and 👤 always stay. For a view that can't do that yet, `--lines 30` keeps titles and lines in progress to that many.
  - `metadata.line` says it shorter than the subject. `metadata.stage` (`planning`, `building`, `review`, `testing`, `merged`, `online`) is said in plain words, such as "being tested", without a symbol; without it the line says "working on". **`metadata.waiting_for` says in plain words what the task is waiting for right now,** in a line of its own below it. Without it nothing is said; take it out once the waiting is over. `metadata.canvas: false` keeps a task off the canvas; it still counts for its milestone. Links, addresses, also of devices at home, and paths are taken out. **All other subjects can be read by whoever has the link.**
  - **How long ago something moved** comes from `metadata.progress_at`, such as `2026-05-04T18:30:00Z` (`date -u +%FT%TZ`): whoever moves a task on sets it then, and nobody sets it when only tidying up. Without it, or with a time without a zone or in the future, the time of the task's file counts, which any change makes new. `--check` names those tasks, and the tasks in progress that the list leaves out, because they have no milestone, an unknown one or one that is done.
- **Stacked pull requests:** `canvas-prs --owner <account> --first <owner/repository>` prints a page that shows which open pull request stands on which, each as a link, with how far it is (`draft, tests pass`) and how long ago it last changed. Use it as the canvas's command like `canvas-list`. **Whoever has the canvas's link can read the page, so say which repositories may be on it:** with `--only <owner/repository>`, given as often as needed, nothing else is asked for, kept or shown, also when a new repository comes along. `--without <owner/repository>` leaves one out instead. If GitHub doesn't know one of these names, nothing is asked for at all, and `--ask` says which one it is. Tests that GitHub never started, such as without a budget left, are `tests not run`, not failed. Only stacks are shown, grouped by repository, the nearest to being merged first; the others are counted. Nothing in it is written by hand: it asks GitHub with `gh`, which must be signed in, about every five minutes while the page is being shown, and keeps the answer in `~/.local/state/agent-canvas/pulls`, readable only for your account. If GitHub doesn't answer, the page says since when; `--ask` then says why.
- **A tap opens a number:** in a compact list, a click, a tap, or Tab and Enter on an entry whose `id` is a number shows it on that page alone, with its lines whole and, if you give it, more `about` it as Markdown. Tap again, or press Escape, to go back. Other pages and the TV stay where they are, and what you show next goes first. The program says `opened: number 12, on one page …`, and `closed: …` on the way back, at most every five seconds and thirty times in ten minutes; after that it says once that it no longer knows which one is open. **The session that started the canvas hears of it with the next message it gets, whoever sends that:** a hook of this plugin, which needs Bun and does nothing without it, adds one line when something else is open than last time, or nothing any more. A tap alone wakes nobody, and no other session hears of it. The plugin has to be switched on in that session; after `/clear` the canvas has to be started anew for this. Without the hook, `live.ts open-now` prints one line with what is open at this moment and for how long, nothing if nothing is, and `Nothing is being shown.` if no canvas runs. **Anybody with the link can cause all of that, so it's never a yes to anything.** The numbers are your own, never the place in the list.
- **Full screen:** a button at the bottom right, on the line with the name. The same button or Escape leaves it. Where the browser can't do it, such as on an iPhone, it isn't there.
- **The text is Markdown:** headings, lists, bold, inline code, links, quotes, tables and blocks of code; in one marked as `diff`, what is added is green and what is removed is red. Any column of the data may have such a `text`. It's drawn with the reader of the call page (`markdown.ts` of Agent Comms), which makes elements and text only: HTML in it stays text, a picture becomes a link, and only http and https links can be pressed.
- **Pictures cover the text:** a topic that has some shows them with its question.
- **Only the titles and the topic on the screen go to the page,** not the text of the others.

**A checklist** (`steps`, in a topic or beside any view) says for each step whether it's the user's turn (`you`, shown as 👤) or the agent's (`agent`, shown as 🤖). The next one stands out by itself, and what is done is crossed out. `waiting` says who waits for it. When all steps are done, the topic stays until its `state` says so.

A topic that doesn't fit is refused as soon as it arrives, with its place in the list in the `problem:` line.

**Out of a folder:** with `start --topics <folder>` each topic is one Markdown file, and nobody has to turn them into `topics`. Whoever has something for the user writes a file, and the canvas does the rest.

If the command prints `topics` as well, such as the tasks that wait for the user, they are added to those of the folder. So the big list, its count and the page `come-back` always have the same entries. Each needs an `id` of its own that stays the same. One that doesn't fit is left out and named in a `problem:` line, and the others are shown. **Their titles go to every page all the time, so nothing may be in them that a holder of the link shouldn't read.**

```md
---
title: "How deep should the pond be?"
kind: question
state: open
since: "2026-05-04 14:30"
ask: "One metre or two?"
show:
  - show/pond.svg | The drawing
---

- Frost goes down far.
- [x] Me: Draw it
- [ ] You: Measure it
```

- **`state`:** as above. `answered` is the same as `done`, and `later` puts a topic aside: it's nowhere until it's `open` again.
- **`show`** (may be missing): a drawing in the folder `show` beside the files, an address of a picture under `--pictures-from`, or `view:<name>`. Any other https address is shown as text. If a drawing is missing, the topic is there without it.
- **Codes stay out:** of each address, also in the text, only what stands before `?` and `#` is shown, and never a sign-in part. Still, everybody with the link can read a topic: nothing private belongs in one.
- **`view:<name>`:** the topic shows what the command prints. The command finds the name in `AGENT_CANVAS_VIEW`; without such a topic that's empty. The question and the checklist aren't shown then, so say what you ask.
- **`- [ ] You:` and `- [x] Me:`** are the checklist. What follows `## Answer` isn't shown.
- **The command** still says what is shown without a topic, and the state under the name. Its own list, pictures and what it has on the left don't count then.
- **A file that doesn't fit** stops no other one. It's named in a `problem:` line, and its last good state stays.
- **Writing a file:** each fact in one line. Write to another name first, such as `pond.md.new`, and rename it: a file that is gone for a moment takes its topic off the screen.
- **Finished files can stay in the folder:** the list gets the last 20, by when they were last changed.

## A session's task list on a TV

```sh
agent-canvas preview --tasks <session id>
agent-canvas show --tasks <session id> --on "Example TV"
agent-canvas stop
```

### How it works

1. `show` opens a room of its own with a random code, for this one time. It is never the room of a call: only one page fits in there.
2. It reads `~/.claude/tasks/<session id>/`, and again on every change.
3. The page joins the room over the link: found at the meeting point, then directly and encrypted between page and Mac.
4. What comes back is printed, a line each, so a session can watch it: `stage connected after 2.1s`, `shown revision 3 at 1280x720, ratio 1, Chrome 142`, `chosen #12`.

| Way to the screen                 | Command               | Where the page runs                                                       |
| --------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| Only on this Mac                  | without `--on`        | Any browser on this Mac, at the address that is printed                   |
| Mirrored                          | `--on <device>`       | Chrome on this Mac, with an empty profile. Google Cast sends its picture  |
| As a receiver (not tried on a TV) | also `--app <its ID>` | On the device. Needs the page at a public address, and its ID from Google |

A task is chosen with the arrow keys and Enter, by touch, or by a click. Mirrored, that means the Mac's keyboard in the Chrome window. Whether a TV passes its remote's keys to a receiver isn't documented.

### What leaves the Mac

- **Of each task only its number, title and state.** Not its description. Links and email addresses in titles are replaced. `--without 12,15` leaves tasks out. **Names, phone numbers and codes in a title stay visible to everybody in the room.**
- **Only titles on the first board are shown,** at most 30 in progress, 20 blocked, 30 next and 12 done. Of a task that is new, renamed or moves up later, the page shows the number and "(title not shown)", unless you add `--titles-of-new`.
- **Look before the TV does:** `preview` gives the titles of the first board as text, in full, and marks what may be a name, a number or a code. The marks are guesses, and a code made only of letters gets none, so every title has to be read. To see the board itself, run `show` without `--on` and go through the whole board with the arrow keys, because a long part continues on further pages. Its heading then says, for example, "5–8 of 12". Then `stop`, start at once with `--on`, and look at the board again. Each start makes a new first board: it also shows titles that were held back before or came in between.
- **The room's code** goes to the page from this Mac's own address or through the Cast connection. It isn't in an address, an argument, a file or the output.
- **Mirrored:** the picture goes from Chrome to the device by Google's mirroring, not over our link. Chrome searches the home network for devices.
- **As a receiver:** the page has to load Google's script from Google, and that script could read what the page shows, and the room's code. It is loaded only on a Cast device.
- This page, the task list, stores nothing.

### If there is no direct connection

On a device it isn't certain that WebRTC works, or that it has the 128 MiB that the code needs for a moment. The page reports each stage, so the output shows how far it came. After 30 seconds without a direct connection the same messages go over the Cast connection instead. The page then says "Live over Cast (stopgap)", because that way isn't the link of Agent Comms.

### Ending it

`stop`, Ctrl-C, or closing the Chrome window ends everything: the page on the device, Chrome with its profile, the room. If the program is killed, Agent Cast notices and ends what it has started. After that, `stop` says what the device reports now. "Ended, but not cleanly" means that the device didn't confirm it.

### Publishing the page

`bun plugins/agent-canvas/page/build.ts <folder>` writes its files. It holds nothing secret and works under any https address. For a receiver, that address is registered with Google: [Google's steps](https://developers.google.com/cast/docs/registration).

## Tests

`bun test` in this folder: no browser, device or internet, and only made-up content. The packages have to be there: `bun install --frozen-lockfile --ignore-scripts` in the folder of the link, `agent-comms/link`.

## Installing

```text
/plugin marketplace add nsheaps/ai-mktpl
/plugin install agent-canvas@ai-mktpl
```

## Licence

PolyForm Internal Use License 1.0.0, see [LICENSE](LICENSE).
