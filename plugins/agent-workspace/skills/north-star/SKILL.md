---
name: north-star
description: Write, review or keep up a North Star, the short text that says where a repository, plugin, module or agent is going. Use when somebody asks for a north star, a direction, a vision or the goal of an agent, wants to review or change one, or asks where such a text belongs (north star, persona or spec). Also use when a new wish may not fit an existing north star.
---

# North Star

A North Star says **where something is going**, in a few lines. Whoever works in that folder should read it to decide what fits and what doesn't. It isn't a list of requirements: nothing has failed because it isn't there yet.

It lies in `.agents/north-star.md` of the folder it's about, and holds for everything below. Several can hold at once, one for the repository and one for a part of it. The lower one adds to the upper one and never repeats or contradicts it.

## Is it a North Star?

| Text           | Answers                                                          | For example                                  |
| -------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| **North Star** | Where is this going, and what is it for?                         | "People can read their notes on any device." |
| **Persona**    | How does the agent behave? Its voice, principles and personality | "It is calm and says when it isn't sure."    |
| **Spec**       | What exactly is built, and how?                                  | "Sync runs every 5 minutes."                 |
| **Task**       | What is next?                                                    | "Add sync for tablets."                      |

**For an agent that works by itself, the North Star is its goal,** almost like a job description: what it's there for, what it takes care of without being asked, and what isn't its job. An agent that coordinates others usually has exactly one North Star, and each North Star one such agent. If the agent is only a file among others, without a folder of its own, put its North Star into that file.

**A persona is written and reviewed the same way** as described below: short, from what the user has said, and without guesses. It lies where the project keeps such texts.

## Write one

1. **Look for what is there.** Read every `.agents/north-star.md` from the repository's root down to the folder, then the folder's README, which may hold a very simple North Star in its first lines. Then search the whole repository for the name: what it's for may stand in a neighbour's text.
2. **Collect what the user has said** about it: in the conversation, issues, decisions. Only that makes a point. If they said different things before there was a North Star, the later one counts. A remark about one case isn't a direction for all. Code, a description in a manifest or a text of unknown origin, which an agent may have written, only shows how things are today. A purpose in the README may go into the draft, if you say below the draft where it comes from, so that the user can correct it.
3. **If nobody has said what it's for, stop and ask.** Write no file: it would only be your guess. Put one question to the user, with what you found and what you'd conclude from it. If it turns out to be a small helper, one sentence in its README is enough.
4. **Extend before you add.** A point that holds for more than this folder belongs in the North Star above: propose that one line to the user, and leave the file as it is until they agree. Write a new file only if this folder has a direction of its own. If another North Star already covers part of it, list which points would move, so that nothing stands in two places.
5. **Write the points.** Begin with one line on what the file governs. Then one or two sentences for each point:
   - Only direction, in the present tense: "An agent can show its ideas."
   - No technology, numbers, file names or steps in a point. They change sooner than the direction. If one matters, it goes into the spec.
   - Its source in brackets, such as an issue, a decision or a date. In a repository that is public, or may be, name the source without quoting private words, and quote them only in the chat.
   - What it is not about, if people could think so.
6. **Make a question of whatever you only conclude,** and of whatever the user left undecided. Questions go where the project keeps them, or else under `## Open` at the end. Once answered, a question becomes a point or a decision, and is removed.
7. **Compare with the North Stars above.** If something the user said contradicts one, that's a question too, which names both sides.
8. **Let nothing vanish.** Tell the user what you left out and where it belongs, such as technology for the spec, also if there is no spec yet. If it's a lot, name the kinds.
9. **Make sure it's found.** Usually no program reads this file by itself. The `CLAUDE.md` or `AGENTS.md` at the root needs a line that says to read every `.agents/north-star.md` from the root down to the folder one works in. If there is none, propose it to the user together with the draft.

If the North Stars nearby have another form, follow theirs. A page is too long. [references/examples.md](references/examples.md) has one for a tool and one for an agent, and shows how to sort sentences.

**Until the user has agreed, it's a draft:** keep it on a branch or in the chat, with a line under the title that says so.

## Review it with the user

1. **Put the whole text into the chat,** not only a link or a summary. Below it, in a few lines: what you left out and what you'd change elsewhere. Leave out the open questions and say that they come afterwards.
2. **End with how it goes on:** ask them to tell you everything they notice; you take all of it and only say okay until they tell you they're done.
3. **While they talk, only acknowledge.** Write their words down as they are. Don't discuss, and don't rewrite yet: a later sentence often changes an earlier one.
4. **When they say they're finished,** change the text, show what is new, and say what you read into their words.
5. **Ask open questions separately,** one at a time, after the review. Only a question that decides whether there is anything to review comes first.

If several North Stars are planned, give the user a list with a checkbox for each, so that they can choose which are in scope. Unless they want it otherwise: unmarked is in scope; checked and crossed out is not a focus now, but still needed. Say so above the list, because many expect the opposite.

It counts once the user has agreed to it, and so does every change. Then the line about the draft goes.

## Keep it up

**Sort each new wish:**

- **Direction:** still true when the next step is done. It goes into the North Star, at the level where it holds.
- **Next step, or a detail:** it goes into a task or the spec.

**If a wish contradicts the North Star, ask.** Show both sentences and ask which one counts now. Never change the North Star silently, and don't work against it either: the user may have changed their mind, or not remember it.

**Take out what has become a detail or is no longer true,** with the user's agreement. A North Star that only grows is soon not read any more.
