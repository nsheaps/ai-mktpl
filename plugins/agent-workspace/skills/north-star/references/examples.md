# Examples

Both are made up. The bold sentences are the North Star, in the user's words. The rest is our reading and the source.

## A tool, still a draft

```markdown
# North Star: notes-sync

_Draft of 6 March, not agreed yet._

Governs this package and its folders. Read the repository's `.agents/north-star.md` first.

- **People have their notes wherever they are.** Our reading: also without a network. (issue 12)
- **Nothing anybody wrote is ever lost, even if two devices change the same note.** (decision of 3 March)
- **It isn't an editor.** (issue 20)

## Open

- **Do several people share a notebook?** Asked on 5 March, not decided.
```

## An agent that works by itself

```markdown
# North Star: release-keeper

Governs this agent. How it talks is in its persona.

- **Users get finished work soon and safely.** (issue 31)
- **It notices by itself when something finished isn't released, and takes care of it.** (issue 31)
- **It never decides what is built.** Our reading: that's up to the maintainers. (decision of 8 April)
```

## The bold text and our reading

The user said: "Nobody should, like, ever lose anything they wrote, even if two devices change the same note."

| Written down as                                                                                               | Good?                                                              |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **Nothing anybody wrote is ever lost, even if two devices change the same note.**                             | Yes: their words, tidied                                           |
| **Notes are safe.** Every version is kept, changes are merged, and conflicts are shown side by side.          | No: the bold text says less than they did, the rest is made up     |
| **Nothing anybody wrote is ever lost.** Our reading: this matters most when two devices change the same note. | No: they said that part themselves, so it belongs in the bold text |

## Sorting sentences

| Somebody says                                   | It is                                | Where it goes                           |
| ----------------------------------------------- | ------------------------------------ | --------------------------------------- |
| "I want to have my notes wherever I am."        | Direction                            | North Star, in these words              |
| "Use SQLite for that."                          | Technology                           | Spec                                    |
| "Keep 30 days of history."                      | A number                             | Spec                                    |
| "Next, add sync for tablets."                   | A next step                          | Task                                    |
| "The button should be blue."                    | A detail                             | Task, or the design                     |
| "It should sound friendly."                     | Behaviour                            | An agent: its persona. A tool: the spec |
| "All our tools should work without an account." | Direction, for more than this folder | The North Star above                    |
| "It could also edit notes."                     | Contradicts "It isn't an editor"     | Ask the user                            |
| "The code retries three times."                 | What is there today                  | Nowhere: nobody has asked for it        |
