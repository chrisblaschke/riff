# Calls, recordings and Riff

Riff only listens while a session is on (⌃⌥Space). It never changes your microphone, its sample rate or your speakers.

**On a call** (Meet, Zoom, Teams, Slack, Discord, FaceTime, Riverside or an OpenAI app has the microphone open, or any tab in Chrome, Safari or Arc does):
- You can start Riff. It only writes, and waits for you to finish a phrase before acting.
- It compares each voice with yours and ignores most of what others say, but a similar voice can get through on short phrases. With headphones it can't hear them at all.
- The bar shows only a short status, never your words or its answers. Anything you type in it does show. The chat panel (⌃⌥H) still shows everything. Riff asks macOS to leave it out of shares like the bar, but that hasn't been tried with every call app, so keep it closed while you share your screen. The few questions that need a click, such as saving over unfinished work on a website, can be answered in the chat panel.
- Riff asks macOS to leave the bar and approval questions out of shares. On macOS 27.0.1 a full-screen capture by a test recorder (ScreenCaptureKit) didn't show the bar. A share from Chrome or another call app hasn't been tried, and Apple doesn't promise it. Riff's pointer and drawings do show.
- If a call begins while Riff is listening, it stops within about a second and says so. If it's in the middle of something, it hears nothing more, finishes, then stops.
- After the call, Riff stays quiet until you end the session and start it again.

Recorders that listen all day don't count as a call.

**Recording your screen.** Outside a call the bar and Riff's voice are in the recording. In tests Riff didn't slow a recorder or leave gaps.

**The purple dot** is on for the whole session, because Riff looks at the screen. It doesn't mean you're sharing. macOS may hold back notification banners meanwhile.

## Five-minute check, on one real call

1. Join a Meet with someone and share your whole screen.
2. Press ⌃⌥Space. The bar should say "You're on a call, so I'll only write". Ask if they see it.
3. Say "scroll down". It should scroll, with no voice.
4. Have them say "scroll up" through your speakers. Usually nothing should happen.
5. End Riff. Ask if your voice or the share dropped at any point.
6. Leave the call, start Riff, then rejoin. Riff should stop by itself.
7. Later, check the call plays back whole in your recorder.
