# riff-mac

An agent doing a job can see and work in the owner's Mac apps through Riff, with `bin/riff-mac`. `riff-mac --help` has every command and step.

```sh
riff-mac see "Notes"              # its controls, and a picture to open
riff-mac do -d "Drums" '[…]'      # up to 60 steps in one go, then what changed and a new picture
riff-mac find "path bar"          # menus, controls, commands and page controls in any open app or tab
riff-mac say "Drums are in. Bass next."
```

**Who can use it.** The thread Riff gave his job to, until the job ends. Another thread asks with `riff-mac ask "what you'd do"`, and only his click on Riff's bar allows it, until he says stop or ends the session. A helper of the thread that has it adds `--thread ID`. The server takes it only from the owner's account on the server or his tailnet login, never from a browser. That keeps agents to what he asked for; it isn't a wall against his own account.

**Same rules as Riff.** Each step goes through the same checks, approvals and "he's using it, so wait" (`mac/MESSAGES.md`). It only works while Riff is on. Steps without an app go to the window the agent last saw, never to whichever is in front.

**Stop.** Saying it, the button or ending the session stops the step under way (about 10 ms in a burst) and refuses the next command.

**Changing his mind.** What he says about the job is held for the agent's next command and between steps, and nothing more is done until it has been read. T3 delivers it as a message as well, but only between tool calls.

**Bursts.** `{"act":"burst"}` plays up to 400 clicks, short drags or keys on a grid in one step. `rows`, `notes`, `hits` and `repeat` are turned into a plain list by `server/mac/burst.ts` and played by `mac/Sources/Control/Burst.swift`, which looks at each spot just before clicking it, then checks for pixel changes at each click and both ends of each drag. This isn't proof of placement: read back the grid and check for missing notes. In a Chromium page in the background, 64 buttons took 2.2 seconds (4.3 with the reading before and after), all correct. It stops at anything that needs approval, and says how many were sent so that `skip` can go on from there. It needs a Riff.app that lists `"burst"` in its hello.

Drags in a web page or Chrome app need the real pointer, so they need `front:true` and wait whenever he moves the mouse.

To use it on the Mac, copy `bin/riff-mac` to `~/.local/bin` there (Node 22 or Bun).
