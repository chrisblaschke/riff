# Riff

Talk about a web page and watch it change. Riff streams your voice to GPT-6.3 Astra on a ChatGPT subscription and applies what you asked for as you say it. With the Mac app it also works in your other apps: "open the pricing thread", "make this bigger", "click Save and go to the next page".

This is a personal project that runs every day on one Linux server and one Mac. Expect to set up a few things by hand.

| Part | Where |
|---|---|
| Server and web studio (Bun) | `server/`, `client/` |
| Chrome extension, for editing real sites | `extension/` |
| Mac app: hears, sees and works in other apps | [`mac/`](mac/README.md), [how to use it](docs/HOWTO.md) |
| Command-line tools for coding agents | `bin/`, [riff-agent](docs/riff-agent.md), [riff-mac](docs/riff-mac.md) |

## Use it
- **Space** (or click the waveform) turns the microphone on. Hold Space to talk only while it's down.
- Point at something and say "this". Click it to keep it selected.
- Draw while you talk, with the button down: circle things ("make these the same size"), scribble over them ("lose this"), drag out a spot ("put a pricing table here"), draw a line ("line these up here"), or drag sideways and say "bigger", then keep dragging to set how much. Circling and scribbling also work without the button.
- By hand: click to select (Shift adds, drag across to select several), then drag it to move it, or pull its handles for size, padding, margin and gap. Alt changes both sides. Double-click to edit words. The panel sets everything else; "All 4" or "Only this" picks how far a change reaches.
- Keys on a selection: Esc or ↑ for what contains it, ↓ for what's inside, ← → for its neighbors, ⌥ with an arrow to move it, Enter to edit words, ⌫, ⌘D, ⌘C/⌘X/⌘V, ⌥⌘C and ⌥⌘V for style, ⌘B, ⌘I.
- Say "undo that", or press ⌘Z. Hold **\\** to see the last version. **Esc** stops work in progress.
- Ask it things: "what font is this?", "show me a few greens". Answer its questions by voice, by clicking, or with **1** to **4**. Hover a choice to try it. Start talking and it stops.
- The menu in the top bar sets how much it speaks. You can also just say "stop talking" or "be chattier".
- **/** types instead of talking. **Use** in the top bar lets you click links and buttons on the page.
- "Take a careful look at the whole page" starts a slower pass that can also see a screenshot.

### Talk to your T3 agents
- "Tell the checkout thread to use the new price", "ask the API agent if it's done", or "start a new agent to build the settings page". The agent gets your words, what you're pointing at and where it is in the source. New ones start as Claude Opus 5.6 on high with full access, and you can name another model or ask for a supervised one.
- Agents you start from Riff put the smallest working version on the page first and leave tests and review for when you pause.
- Their questions and results show up in **Agents** and in the bar. Answer by voice, click or number. Permission requests are only answered in T3.
- Agents reach Riff with [`riff-agent`](docs/riff-agent.md).

### Give feedback on your own apps
On the Mac, in any app, say the word, pause, and go on: "Feedback: the caption covers the button." It goes to one fixed T3 thread at once, with your exact words, the app and page in front, and a standing request to check for duplicates, fix, verify and ship. Riff says which app it went to. Put any other way ("send that as feedback"), it goes to the same thread about two seconds later.
- "Riff feedback: ..." always goes to Riff's own thread. "Feedback on Sundial: ..." or "Sundial feedback: ..." goes to Sundial's. Plain "feedback" is about the app in front if it has the name of one of your T3 projects or groups, and otherwise about Riff.
- Riff asks once which thread takes an app's feedback, and once in each place whether plain "feedback" there is about that app or Riff. To set or change a thread, open it and say "send feedback on Sundial to this thread". Only your own threads can be used. The answers are in `~/.local/state/riff/feedback.json`.
- In your own voice it leaves about 0.6 s after you stop talking, on the quick local listen. If the second listen makes out other words, those follow, and if it wasn't you or wasn't feedback, it's taken back. Any other voice waits for the second listen.
- "How's my feedback going?" reads the thread the last one went to. "How's the Sundial feedback going?" reads Sundial's.

Each project is a plain `index.html` and `style.css` in `~/riff-projects/<name>`, with one git commit per change.

## Use it on a real site
Riff can change a site from its own running dev server, in your normal Chrome, and write each change into the project's source.

1. Open `/extension` on your Riff for the install steps (one command, then "Load unpacked").
2. Open the site and press **Option+R** (**Alt+R**), or click Riff in the toolbar. Enabling a site reloads once. After that the shortcut switches **Edit** and **Browse** in this tab without reloading. Choose **Turn off site** in the bar to disconnect the editor for the whole site.

The first click asks for all sites at once, so that Riff on the Mac knows what each open tab can do while you talk to it. It still only changes sites you turn on. If you say no, the next click asks for that site alone.

- Riff finds the project from the port the site runs on. When it can't, it asks for the folder. The source has to be on the machine Riff runs on.
- You see a change at once. It's written to the working folder the dev server is using, on whatever branch is checked out, and never committed. To keep your checkout clean, run the dev server from a git worktree and open that instead.
- Lines someone else changed but hasn't committed are left alone until you say "go ahead".
- A change to shared code says how many places it reaches. Say "only this one" to change just the one you point at.
- The microphone stays on while a page reloads and works for one site at a time. It stops when you turn Riff off or close its last tab. With several tabs open, Riff works on the one you used last.
- Riff finds the code itself: from the server that's running the site, or by searching `~/code` (`RIFF_CODE_ROOTS`, colon separated, needs `rg`) for the words on the page. If several copies match, it asks which one.
- For a page on a shared pages server (`RIFF_PAGES_URL`, `RIFF_PAGES_TOKEN_PATH`), the published page is the source, so edits are live there at once. Riff never overwrites a newer version from someone else.
- Undo restores the source too, and keeps anything you wrote in the same file since.

## Run it
`bun install && bun start`, then open http://localhost:18470. Browsers only allow the microphone on localhost or HTTPS.

| Setting | Default |
|---|---|
| `PORT` | 18470 |
| `RIFF_PROJECTS` | `~/riff-projects` |
| `RIFF_VOICE` | `eve`, any [Pocket TTS voice](https://github.com/kyutai-labs/pocket-tts) |
| `RIFF_USERS` | tailnet logins allowed in, comma separated. The first is the owner. Unset, only this machine can connect |
| `RIFF_PUBLIC_URL` | the HTTPS address browsers and the extension use. `http://localhost:18470` |
| `RIFF_OWNER` | your name, for the prompts. "the user" |
| `RIFF_WORKER_ROOT` | where Riff's own shell runs, and the T3 project long jobs go to. Your home folder |
| `RIFF_MAC_HOST` | your Mac's ssh name, for its open tabs, history and photos. Off when unset |
| `RIFF_FEEDBACK_THREAD` | the T3 thread that gets feedback on Riff itself, as `threadId` or `environmentId/threadId`. Unset, Riff asks the first time |
| `RIFF_T3_PERSON` | your T3 person id, if other people share that T3 |
| `RIFF_T3_PEERS` | other T3 machines it may use, comma separated |
| `RIFF_AZURE` | a Pi provider on Azure for page edits when ChatGPT's limit has run out. It costs money. Off when unset |
| `RIFF_MEMORY` | a command that looks up your own notes, for "why did we do that?". Riff runs `<command> [-p project] search\|recall "<question>" 8`, in the folder of the T3 thread in front of you. `search` is quick and comes first, `recall` also finds other wordings. Both print one record to a line as `- [id] text`. Then `<command> [-p project] get <id> <id> <id>` prints the best three whole, each after a `## ` heading. An exit code other than 0 means that folder has no notes. Off when unset |
| `RIFF_EARS` | a Python with the [local speech models](server/ears/README.md). Off when unset |

Anyone who gets past `RIFF_USERS` can run commands as you: the Mac side has a shell. Keep Riff on a private network, such as behind Tailscale Serve, and never expose it to the internet. `deploy/riff.service` is an example systemd unit; edit its folder, the path to `bun`, and add your settings.

**On the Mac:** `mac/install.sh` builds and signs the app with a Developer ID certificate. The team ID `8XN2782H4M` is mine; put yours in `mac/requirement.txt`, `mac/install.sh`, `mac/test/run.sh`, `mac/Sources/Control/Control.swift` and `mac/Sources/Session/PageMicrophone.swift`. Then set the server's address, `wss://…/mac`, in the app's Settings. Plain `ws://` works only for a server on the same Mac, such as one reached through `ssh -L`, and only while `RIFF_USERS` is unset.

It signs in with Pi's ChatGPT login (`~/.pi/agent/auth.json`), read fresh for each connection. Some ChatGPT accounts can't send Astra audio even though the model list says they can, so Riff plays Astra a known clip at startup and tells you if it wasn't heard.

## How it works
- `client/mic.js` sends 20 ms of audio at a time. `server/vad.ts` finds speech.
- `server/engine.ts` asks Astra as soon as there's enough to go on, about once a second while you talk and again when you pause. Each answer replaces the last, so an early guess is corrected without leaving anything behind.
- Astra writes one-line edits (`server/ops.ts`), each applied when its line is complete (`server/doc.ts`). The page is always the saved version plus the edits still in progress, replayed in order.
- Checks wait for a pause (`server/quiet.ts`), so they never slow down the next request. Then `server/shot.ts` looks for text a color change made too faint, and has Astra fix it.
- `client/editor/` is the on-page editor. It reads live elements and computed styles, draws in a closed shadow root, and sends every change as the same edit language Astra writes. `startEditor({ send, owned })` runs it on any page; with `owned: false` it leaves that page's elements and attributes alone.
- `client/editor/gesture.ts` reads mouse paths as shapes. `server/pointing.ts` lines them up with the recording.
- `server/speech.ts` decides when Riff talks, and `server/pocket.ts` runs its voice: [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) on the CPU, downloaded on first use (about 25 MB, plus 220 MB of model). Weights by Kyutai and the default voice from the VCTK corpus are CC BY 4.0. Without it, the browser's own voice is used.
- `client/speech.ts` plays the voice and `client/replies.ts` draws captions and questions. Neither depends on the studio page.
- `server/astra.ts` keeps spare connections open. It uses the same undocumented ChatGPT endpoint as Codex and Pi, which can change without notice.

### Real sites
- `extension/` puts Riff's bar in the page. `extension/hook.ts` runs in the page to ask React, Svelte or Vue where an element came from. Everything it says is checked against the project before use.
- `client/site.ts` draws changes over the page and takes them off again once the page's own source shows them, comparing the two within one frame.
- `server/apps/site.ts` keeps the journal behind undo. `edits.ts` makes most changes in a few milliseconds with code. `writer.ts` has Astra write the rest, and it can only touch files that Riff picked.
- An edit that stops the site compiling is taken out at once, then tried again.

## Check it
`bun test`, `bunx tsc --noEmit`, and with a server running, `bun test/live.ts <port> <project> "say:make it bigger" "typed words"` to speak to it and print timings.

[How Riff answers, and why](docs/talking-back.md).

## License
[MIT](LICENSE). Third-party code and models are in [THIRD_PARTY.md](THIRD_PARTY.md) and [mac/THIRD_PARTY.md](mac/THIRD_PARTY.md). Not affiliated with OpenAI.
