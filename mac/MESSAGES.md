# Mac control messages

Riff.app reads and acts on the Mac through these messages. Inside Riff.app, call `Control.shared.handle(data, from: .riff)`. Nothing outside the app can send them: the normal build listens on no socket. A test build (`test/run.sh` makes and removes it) also listens on `~/Library/Application Support/Riff/control.sock`, for the signed test tool and the test windows only.

- Every message has `"message"`. Add an `"id"` number to match replies, which can come back in any order.
- Every reply has `"ms"`. A message Riff can't carry out returns `{"error": "why"}`.
- Screen positions are in points from the top left of the main display. Displays to the left or above have negative positions.
- Calls block until finished. Send `stop` from another thread.

## ready
Send when he starts talking. Opens the live picture of each display and asks open Chromium and Electron apps to describe their pages, which takes them about two seconds.
```json
{"message":"ready"}
{"liveDisplays":2,"ms":60}
```

## status
```json
{"message":"status"}
{"version":"0.1","build":"20261222093931","watching":true,"liveDisplays":2,"pointer":[3561,649],"waiting":[{"token":"ok-3f352e77","step":"Clicking \"Send\"","approved":false}],
 "displays":[{"id":5,"frame":[0,0,2304,1296]},{"id":3,"frame":[2304,108,1920,1080]}],
 "private":{"SLEventPostToPid":true},"ms":0.2}
```
`watching` must be true: Riff won't act if it can't see his input. `waiting` lists the steps he's been asked about. `private` lists each private macOS call and whether it was found. Frames are `[x, y, width, height]`.

## windows
Front to back.
```json
{"message":"windows"}
{"windows":[{"id":392115,"app":"Electron","pid":36852,"title":"Riff Test Web","frame":[20,816,700,470],"onScreen":true}],"ms":10.5}
```

## see
Reads the controls in a window. Give `window`, or `app` (name or bundle ID), or neither for the front window.
```json
{"message":"see","window":392115}
{"window":{"id":392115,"app":"Electron","pid":36852,"title":"Riff Test Web","frame":[20,816,700,470],"onScreen":true},
 "controls":["k617 button \"Add\" [30,858 40x22] focused","k626 checkBox \"Loud\" =\"0\" [34,1024 13x13]"],
 "count":2,"complete":true,"readMs":29.4,"ms":50.7}
```
A line is: ID, kind, name, value after `=`, `[x,y widthxheight]`, then states such as `focused` or `selected`. IDs last while the control exists.

- `"changes":true` returns `changes` since the last `see` instead of `controls`: `["changed k626 checkBox \"Loud\" =\"1\" [34,1024 13x13] focused"]`. Lines start with `new`, `changed` or `gone`.
- `limit` (400 controls) and `ms` (120) cap a reading. `complete:false` means it was cut short.
- `"everything":true` includes controls scrolled out of view.
- If the app doesn't describe its window, you get an error. Use `look`.

## at
The control under the pointer, or at `x`, `y` on screen.
```json
{"message":"at"}
{"control":"k617 button \"Add\" [30,858 40x22]","inside":["Window \"Riff Test Web\""],"point":[50,869],"app":"Electron",
 "window":{"id":392115,"app":"Electron","pid":36852,"title":"Riff Test Web","frame":[20,816,700,470],"onScreen":true},"ms":5.4}
```

## look
Pictures as base64 JPEG. With no options, one of every display.
```json
{"message":"look"}
{"pictures":[{"picture":"p602","display":5,"width":2304,"height":1296,"captured":1797954506.64,
 "pointer":[3561,649],"pointerInPicture":[3561,649],"bytes":504179,"jpeg":"/9j/4AAQ..."}],"ms":18.7}
```
- `display` picks one display. `maxWidth` shrinks display pictures to that many pixels across; spots in them still work. `window` or `app` pictures one window, even when it's covered; that reply is a single picture with no `pictures` list, plus its `window`.
- `"scale":2` gives a sharper window picture. `quality` is JPEG quality from 0 to 1 (0.7).
- `"drawings":true` includes Riff's cursor and drawings.
- A picture can be used for a minute, or less if memory runs short.
- Use `picture` with pixel positions in it to act or draw. `captured` is seconds since 1970. `pointerInPicture` can fall outside the picture when the pointer is on another display.

## do
Runs steps in order and checks each one.
```json
{"message":"do","steps":[{"act":"click","on":{"find":"Loud"},"window":392115}]}
{"status":"done","left":0,"outcomes":[{"step":0,"act":"click","status":"done","how":"accessibility",
 "changed":["changed k626 checkBox \"Loud\" =\"1\" [34,1024 13x13] focused"],"actMs":6.6,"ms":45.5}],"ms":55.4}
```

**Where** (`on`, `from`, `to`) is one of:
- `"k617"`, an ID from `see` or `at`
- `{"find":"Save","role":"button"}` with `window` or `app`, for something an earlier step will make appear. `role` is optional.
- `{"picture":"p602","x":410,"y":220}`, a spot in a picture. This works in any app, including canvases and games. The picture can be up to a minute old; Riff compares the spot with the screen before acting.

**Steps**

| `act` | Example |
|---|---|
| `press`, `click`, `right`, `double` | `{"act":"click","on":{"picture":"p602","x":410,"y":220},"keys":"shift","count":2}` (`keys` are held; `count` repeats) |
| `hover` | `{"act":"hover","on":"k12","front":true}` |
| `drag` | `{"act":"drag","from":"k12","to":{"picture":"p602","x":600,"y":300}}` |
| `scroll` | `{"act":"scroll","on":"k40","by":[0,300]}` (right, down, in points) |
| `type` | `{"act":"type","on":"k622","text":"Grace","replace":true}` (without `replace`, types at the caret) |
| `keys` | `{"act":"keys","keys":"cmd+k","window":392115}` |
| `menu` | `{"act":"menu","path":["File","New Item"],"window":392115}` |
| `open` | `{"act":"open","app":"Notes"}` (a name as spoken, or a bundle ID; see below) |
| `switch` | `{"act":"switch","window":392115}` |
| `peek` | `{"act":"peek","on":"k12"}` (opens a dropdown, reads its choices, closes it) |
| `command` | `{"act":"command","command":"its id","app":"Notes","text":"…","thread":{"environmentId":"…","threadId":"…"}}` (one from the app's own list; `send` and `destructive` ones need his click) |

A step chosen without a model can carry `focusPid` and `focusWindow`. It only runs while that app and window are in front, and is `stopped`, never retried, when they aren't.
| `burst` | `{"act":"burst","on":{"picture":"p602","x":100,"y":200},"size":[640,176],"grid":[16,8],"hits":[[0,1],[4,2,7,2]],"what":"Drum steps"}` |

**Bursts**
- Up to 400 `hits` in one step: `[column,row]` clicks and `[column,row,column,row]` drags, from 0 at the top left. `on` is a control, whose whole frame is the area, or the area's top left in a picture with its `size`. Without `grid`, hits are in pixels of the picture, or points in the control. `taps` presses keys instead: `["a","shift+b","right"]`.
- Every spot is looked at just before it's clicked. The burst ends at one that needs approval, a password field, or a window that has come up. The result is checked once: `changed` says how many spots look different, and which don't.
- `did` is how many were sent. When it's cut short, send the same step with `skip` set to that. If he gets in the way, it waits and goes on from where it was. `perMinute` slows it down (2000 by default).

Any step can also have:
- `"front":true`: may bring the window forward or borrow the real pointer. Without it, a step that needs either fails with `needsFront:true`.
- `"what":"The bin icon. Deletes the selected file."`: what the thing is and what will happen. **Required** when Riff can't read a name: an icon, a canvas or picture spot, a drag to or from either, or a shortcut that's in no menu. Without it the step fails. Riff checks this text for risk too, and shows it to him when it asks. `hover`, `scroll` and keys that only move around don't need it.
- `"moving":true`: the picture is expected to change, as in a game, so don't refuse a spot for changing. The same window must still be there, and Riff reads the spot again just before acting, so a "Delete" that slides under it still needs approval.
- `"risky":true`: Astra knows this sends, buys, deletes or changes security. Works on every kind of step and always asks him. Riff catches many of these itself, but not all.
- `"approval":"ok-3f352e77"`: see `approve`.
- `"expect":"Save"`: the label of the control ID in `on` (or `from`), as you read it. If it says something else now, ignoring case and spaces, the step fails with "changed since you read it" and nothing happens. Ignored for `find` and picture spots.
- `type` works only in text fields. To type where Riff can't see a field, click there first, then type without `on`.
- Delete and Backspace need approval unless an editable field has the keyboard. Space and Return on a focused button are checked by its name.
- Edit menu commands, such as Paste, get the same checks as typing, as `keys` or `menu`. Nothing is typed or edited if Riff can't tell what has the keyboard.

**Attaching a Finder file to a draft**
- Prefer `{"act":"drag","app":"Finder","front":true,"from":{"find":"picture.png","role":"textField"},"to":"k617","what":"Attach picture.png to the draft"}`. Use the actual filename and the compose field ID from the destination window. Leave part of that field visible outside Finder. The Mac checks both ends again after raising Finder. A changed source highlight doesn't confirm a drop.
- Alternatively, copy in Finder with `cmd+c`. Check `changed` for the intended file and count before pasting. A changed Finder status bar isn't proof of a copy. A `cmd+v` in the same batch is refused if the clipboard changed again. If Paste is still disabled after focusing the field, use the named drag.
- Check for an attachment preview before retrying. Attaching isn't sending: leave the draft alone unless asked to send.

**Opening an app by name**
- Riff looks for the exact name, then the same name ignoring case, spaces and punctuation, then one with every spoken word in it: "Studio" finds "Draw Studio". The first of these that matches anything decides.
- If several match, it takes the only one that's running, not counting background helpers without a Dock icon. Two apps with the same name are separate choices, such as "Notes (Apple)" and "Notes (Applications/Tools)", and `open` takes those too. The exact name alone means Apple's app if the others are in subfolders or your own Applications folder and aren't running. Otherwise the step fails with `"why":"Several apps match"` and up to 6 names in `choices`. Ask him which, then send that name.

**Return and new lines**
- Return, Enter or a new line in a terminal, a chat, or a field that sends needs his approval, as `keys` or inside `type`.
- In other web editors, `type` starts new lines with Shift+Return, which doesn't send, and doesn't ask. `keys:"return"` there does ask.
- Text with a Tab is refused where Tab would move to another field. Other control characters are always refused.
- Nothing is typed unless Riff can tell which window and field has the keyboard, or while a password field has it.

**For the whole request**
- Stop, or his input, counts from the moment the request arrives, even if it's waiting behind another one.
- `ifBusy`, when he uses the Mac: `"stop"` (default), `"wait"` until he pauses, or `"continue"` with background steps.
- `perMinute` limits the action speed.
- `"keepGoing":true` carries on after a step that isn't done.

**Status**, for each step and overall:

| Status | Meaning |
|---|---|
| `done` | Riff saw the result. `changed` says what. |
| `couldn't confirm` | It was sent, but nothing visibly changed. Look before trying again. |
| `failed` | Nothing was done, or the result was wrong. `why` explains, such as "k31 changed since you read it". |
| `needs approval` | Not done. `approval` holds the token for this exact step. |
| `stopped` | He said stop or pressed Stop. `stoppedAfterMs` is how long stopping took. |

Outcomes can also say `tookFront`, `windowRose` (the app raised its own window) and `movedPointer`. `left` counts steps not tried.

## Approval
When a step ends with `needs approval`, Riff shows him a panel. **Only his own mouse can approve, on that panel.** There is no message for it: `approve` always returns an error, and a spoken yes doesn't count. Events made by Riff or another program are ignored.

After he clicks Allow, `status` shows `"approved":true`. Send the same step again with `"approval":"ok-3f352e77"`. It works once, for two minutes, for that exact step on that exact control. It ends if anything readable in the window changes first (the recipient, the text, the selection, the document), or when he says stop. Password fields can't be approved. If something changed, or the window couldn't be read completely, the step asks again with a new token. A step sent with an approval it doesn't match is never done, even if it's harmless.

Questions wait in line, and a new one never replaces one he hasn't answered. The two minutes start when he sees it. The panel shows what Riff itself read. Your `what` goes on its own line, as "Riff's description". While he's being asked, all drawings are hidden and `draw` is refused.

## stop
```json
{"message":"stop"}
{"stopped":true,"ms":0.1}
```
The on-screen Stop button also stops Riff. With `ifBusy` `"wait"`, his own input only makes a step wait, and only when it's in the way: any input for a step that uses the real pointer or the front, and keys or clicks in the app Riff is working in. Stop also cancels waiting requests and approvals.

## draw
Draws over any app, on any display. Clicks pass through.
```json
{"message":"draw","seconds":8,"marks":[{"shape":"circle","on":"k617","color":"red"},{"shape":"arrow","from":"k626","on":"k617","text":"Then this"}]}
{"message":"draw","marks":[{"shape":"circle","on":{"menu":["View","Show Path Bar"],"app":"Finder"}}]}
{"message":"draw","marks":[{"shape":"circle","on":"k617","then":"Large"}]}
{"drawn":2,"ms":2}
```
Shapes: `point` (moves Riff's cursor there without clicking), `circle`, `box`, `underline`, `arrow`, `path`, `text`. `on` and `from` take an ID or a picture spot. `path` takes `"points":[[10,20],[30,40]]`, in `picture` if given, otherwise on screen. `color` is a name or `#RRGGBB`; `width` is 1 to 20. Without `seconds`, drawings stay until cleared.

## note
Writes a few words beside each thing, in the empty space of its window, one after another. Riff picks the place from a picture and draws the line. If something is scrolled out of view, it waits until he has read the notes already there, takes them down, scrolls there and goes on. Notes come down when what they're about moves. `quick` gives less time to read. `fresh` starts over. Without it they go on from the last call, unless he has scrolled away since.
```json
{"message":"note","quick":true,"marks":[{"shape":"text","on":"k12","text":"Ask in plain English"},{"shape":"text","on":"k30","text":"Rain adds 12 minutes"}]}
{"drawn":2,"ms":31}
```
It replies once they're on their way, not when the pen is done. `error` says which couldn't be placed.

## clear
Removes the drawings. `"read":true` first waits until he has had time to read the notes.
```json
{"message":"clear"}
{"cleared":true,"ms":0.2}
```
