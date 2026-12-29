# Using Riff on your Mac

**Start:** press **⌃⌥Space** and talk. The bar at the top shows your words as you say them, then what Riff is doing. Pause when you're done; you don't press anything. The same keys end the session, and so does locking the Mac or letting it sleep.

**Stop:** say "stop" or "never mind", or press the red Stop button. Using the mouse or keyboard never stops Riff: a step that needs the app or pointer you're using waits a moment, checks the screen again and carries on.

**Mute:** click the microphone on the bar, or press ⌃⌥M in any app, and again to unmute. "Ignore me" or "mute yourself" mutes too. Outside calls, Riff takes what it hears while unmuted as meant for it. If you mute in mid-sentence, that sentence is dropped.

 Stop also stops a T3 job it started. Ending the session doesn't.

**Read back:** press ⌃⌥H in any app, or click the words or the speech bubble on the bar, to open the whole chat with full answers and everything Riff did. The orange line shows how far back Riff remembers.

## Things to say
- "Open the pricing thread." "Go to the page with the bakery hours." You don't need the exact name.
- "Make this bigger", "reply to this one", while pointing at it.
- "Click Save, then go to the next page." "Scroll down." "Type: I'll be there at five."
- "What does this error mean?" "Show me where to change the font."
- On one of your own websites in Chrome: "Make the headline green." Then "undo that". Press ⌥R in Chrome to connect a site once (one reload). After that ⌥R switches Edit and Browse in the current tab without reloading. Use “Turn off site” to disconnect the editor. While this session is on, talk and point. To click things, drag their handles or double-click words, end it with ⌃⌥Space and use the bar on the page, which has its own microphone control (Space). Hold to talk; release to stop. A reload ends a hold. Tap once for hands-free across reloads and again to stop.
- To design a new page from nothing: open your Riff server in a browser, press Space and say what you want.
- "Find out why the build failed and fix it." Longer work goes to T3. Riff says "On it" and tells you when it's done, with a button to open the thread.
- "Come to the left screen", said to the bar itself.

## Show Riff a sound

With the instrument or grid visible, say “Make the bass go like this” and make the sound. Or say “Add a melody that goes like this” and hum it. Leave a small gap before the demonstration, not a separate turn. Riff listens for the rhythm and tone, then uses the app’s visible controls. Check the grid and settings it changed.

To keep your voice, say “Chop up my voice at this speed” and repeat a word or short phrase in time. Riff saves a single cut and a whole-bar loop as WAV files in `~/Music/Riff` on the Mac. If the app can’t import them, drag the loop from that folder onto a track. A sound imitation by itself doesn’t save samples.

## Chrome page microphone on macOS

The extension uses Riff.app's microphone so Chrome stays recognizable as a call app. Install both the app (`mac/install.sh`) and extension 1.3 or later. Only the page editor uses this bridge, not the standalone studio. If the app or native host is missing, the editor shows a microphone error rather than opening Chrome's mic. The relay accepts only Riff's extension ID from signed Google Chrome. Only the running Riff login agent can open the mic. A disconnect, lock, sleep, Mac voice takeover or 15 seconds without messages closes the page microphone. No change to a meeting recorder's automatic meeting settings is needed.

## Worth knowing
- Correct yourself in the same breath: "open Notes, no wait, Mail". After about two seconds of silence it may already have started.
- If it misheard, your words on the bar show how. Just say it again, or use the keyboard button to type it.
- It tries to ignore other people, but their words can show on the bar for a moment.
- For names, code and exact punctuation, check what it typed.
- To make it quiet, or to have it speak only with headphones, use the menu bar icon, then Settings.

## What still needs your click
Sending, posting, buying, deleting, and changing security or sharing. A panel at the bottom of the screen asks first. Click **Allow** or press **⌃⌥Y**; **⌃⌥N** says no. Saying yes isn't enough, and with no answer in two minutes it leaves it alone. When a T3 job wants permission for something, answer in T3.

## If something's wrong
- **"Connecting to Riff…"**: it can't hear you yet. If it stays, the server or Tailscale is down.
- **"I can't reach ChatGPT"**: nothing on your Mac is broken. Try again in a minute.
- **"Can't hear you on…"**: click that line to choose another microphone.
