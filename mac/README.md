# Riff for Mac

A menu-bar app that holds Riff's macOS permissions and controls the Mac: it listens, reads windows, takes pictures, acts and draws. Riff's server turns what it hears into steps (`../docs/mac-link.md`).

Press **⌃⌥Space** to start talking and again to end. The bar at the top center shows the microphone level and what Riff heard or is doing, with buttons to mute, type, stop and end. Drag it anywhere. ⌃⌥M mutes and unmutes in any app. Change the shortcut and the server in the menu bar under Settings.

- `MESSAGES.md`: the messages it accepts
- `test/run.sh`: the repeatable test, in its own windows. `--rounds 3 --only "spot"` runs part of it.

`./install.sh` builds, signs, installs to `~/Applications/Riff.app` and opens it. `--build` stops after checking the signature. `~/Library/Application Support/Riff/status.json` has the latest results, and `checks.log` beside it has one line per check with the build that ran it.

`Sources/Session` is the conversation: `Session` (start to end), `Voice` (microphone and speech), `Eyes` (what the server is shown), `Link` (the connection), `Bar`, `Ask` (approvals) and `Shortcut`. `session-test/fake.ts` tests it against a stand-in server: run `RIFF_TEST=1 ./install.sh`, then `bun session-test/fake.ts`, then `./install.sh`. A test build only talks to 127.0.0.1 and opens no audio device, except in the test named `microphone`, which needs the user's agreement.

## The microphone
Riff uses plain microphone input. **Don't switch it to macOS's voice processing** (`kAudioUnitSubType_VoiceProcessingIO`, or `setVoiceProcessingEnabled`): just creating that unit changes the microphone for every app, took 1 to 4 seconds here, and cut off the user's meeting recordings on December 22, 2026. Instead, while Riff speaks, the server gets silence unless he's clearly louder than Riff's echo (`Gate` in `Voice.swift`).

Riff opens it only when a session starts or he presses Check Again. If the microphone changes during a session, Riff reopens it once and then waits for him. Spoken replies are on only with headphones unless he changes that in Settings; captions always show.

## Approving a step
Only his own hand can approve: a click on Allow or ⌃⌥Y (⌃⌥N refuses), and not in the first half second. Riff checks where each click and key came from, so it ignores its own, the server's, other programs' and Accessibility presses. A remote-control or key-remapping program that sends its own events can't approve either.

## Permissions
| Permission | Used for | Checked by |
|---|---|---|
| Microphone | hearing you | macOS's own setting. **Check Again**, or starting a session, records a moment from the built-in microphone |
| Accessibility | reading the control under the pointer, clicking, typing | reading the Dock, then sending a tagged F20 key-up and catching it before any app sees it |
| Screen & System Audio Recording | screenshots | a 64×40 screenshot kept in memory |

Settings calls Accessibility **Device Control and Data Access** in macOS 27.0 to 27.2, and **System & App Protection Override** from 27.3. Checks run at launch, when the window opens, when something is turned on, and every 6 hours. None of those open the microphone, because that can cut off another app's recording.

Tested on 27.0.1, nothing else is needed:
- A Carbon hotkey (`RegisterEventHotKey`, press and release) and the pointer's position work in an app with no approvals.
- Accessibility also covers listening for and sending input. An approved process with no Input Monitoring entry could do both.
- Avoid AppleScript and Apple events. Each target app triggers its own Automation prompt, which can't be approved ahead of time. Use Accessibility.

## Keeping approvals
macOS ties an approval to the app's designated requirement (`requirement.txt`). Don't change it, the bundle ID or the location. `install.sh` refuses to install if the requirement differs.

Riff is signed with Developer ID because its requirement names the team, `8XN2782H4M`. Apple Development's names one certificate, so a replacement could drop every approval. When the certificate expires the installed app keeps working, but the next build needs a new one from the same team.

## Screen recording reminders
macOS 27.0.1 still has the "bypass the system private window picker" reminder. Its capture service (`replayd`) asks when an app hasn't captured for 30 days, and the first time. On this Mac, apps used regularly since July haven't been asked again. Riff's 6-hourly check keeps it inside that window. macOS can also show a notice that an app has been accessing the screen, which needs no answer.

The only full exemptions are the system picker (you choose the window every time), Apple's `persistent-content-capture` entitlement (remote desktop apps only) and device management.

## Start and restart
`io.ax0s.riff.agent.plist` is registered with `SMAppService`, so launchd starts Riff at login and restarts it after a crash. Quit stays quit until the next login. Opening the app by hand hands over to the launchd copy.
