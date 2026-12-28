# What we learned on a real TV

From one TV with Cast built in. **Seen:** somebody saw it on the TV, or the TV asked our server for it. **Documented:** a maker says so. **Guess:** neither. Other TVs may differ.

## Finding

- **A TV with Cast built in may say that it isn't showing its Cast screen** although nobody is watching. Seen. So say it when the TV is found, and cast at once when the user asks.
- **A sleeping TV doesn't answer, or can't be reached,** although it may still be listed. Seen. It has to be turned on with its remote; no maker's page we found says that Cast can wake it.
- **Chrome may not find a TV that `list` finds.** Seen. The likely cause is macOS's permission for the local network (guess): System Settings, Privacy & Security, Local Network. Only the user allows it. Look for Chrome and for the app from which it was started ([Apple](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)).

## Showing

- **"Fetched" isn't "visible".** The command said "Shown" twice while the screen was black. Seen. Ask the user what they see.
- **The TV fetches a picture twice within a second,** and stayed black when the Mac had stopped serving after the first time. Seen. The picture appeared with a server that stayed up; JPEG and a CORS header were changed in the same try, so the cause isn't proven. That is why `show` goes on as long as the picture is up. Never end it to tidy up.
- **Before and after an app is replaced, the TV shows its home screen,** for about 10 seconds with a web page. Seen. Tell the user before the picture goes away, or they think that it broke.
- **Web pages worked through a stranger's receiver (DashCast).** Seen. It isn't part of this plugin. Don't use it unless the user has decided so: its author's page gets the full address of ours, so nothing private may stand on the page and no code or name in the address.

## Staying on

- **With a still page the TV fell asleep within minutes.** Seen.
- **Only video in full screen may hold off the screensaver.** Documented by one maker for the apps on its TVs; whether it counts for Cast isn't stated.
- **A small silent film in the corner plays,** but nobody has seen yet that it keeps the TV awake. Recording a film inside the page froze the page. Both seen.
- **The screensaver protects the screen.** Whatever holds it off needs an end, and something in the picture has to move.
- **The TV can close a page by itself.** Seen once, just as the page reloaded itself; the cause is unknown. If it is gone, look first at what runs now (`list`). Somebody may have left it on purpose. Never put it back over something else, and not again and again.

## Ending

- `stop` says what the TV reports afterwards. That isn't always what one sees, so ask.
- If "The picture may still be there" is said, `stop` ends it once the TV answers again and says that it is ours. If it doesn't say so, somebody has to end it on the TV. Only tried with stand-ins.
