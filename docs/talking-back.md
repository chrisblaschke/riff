# How Riff answers
22 December 2026. The starting position held up: the page is the answer, and speech is for what it can't show.

## What others do
| | How it answers | Lesson |
|---|---|---|
| OpenAI Skydive | Labels and drawings on screen, no voice | Testers asked for voice back, and for on-screen notes only on things to look at |
| Claude Design | Text questions first, 1 to 5 options on a canvas | Options you can see beat questions about taste. Questions before any work are slow |
| Stitch Live | Talks, asks, explains its decisions aloud | Explaining what's on screen costs more time than looking at it |
| Claude Code voice | Speaks questions, plans and answers | Complaints: questions queued for over a minute, too much confirming |
| ChatGPT voice | Always speaks | Disliked: "mm-hmm", "let me think", follow-up questions, reading the screen aloud |
| Gemini Live | Can choose silence, or cut in | Silence as a choice is right. Cutting in while someone designs is not |
| Figma's agent, T3 voice input | Dictation in, text or canvas out | The words land in a box, so nothing shows what "this" was understood as |

These come from product pages, reviews and user reports, not hands-on tests.

## What Riff does
- **While you talk**, the thing it thinks you mean is outlined, named, and moves with your voice.
- **After a change**, a caption beside it gives only what you can't see: old and new numbers, the old words, how many places. No caption for a new color, and none while a page is being built.
- **It speaks** to answer a question, report a problem, admit something it made up, or ask. If you typed, it answers in text.
- **It never waits for an answer.** The likeliest change is on the page first. It asks only when a wrong guess is costly, or when you wanted choices. Hover an option to see it; say it, click it or press its number to keep it. That is instant, and one undo.
- **Any sound from you pauses it** at once. If you carry on, it drops the rest.

Not copied: filler sounds, spoken confirmations, reading options aloud, interrupting, an animated face or cursor.

## The voice
| | First sound, warm | Cold | Blind score /10 |
|---|---|---|---|
| **Pocket TTS** (chosen), CPU, streams | 40 ms; 70 to 120 ms once its opening silence is cut | 0.3 to 0.5 s | 9 (`eve`) |
| Kokoro, CPU, whole sentence at once | 260 to 1,400 ms | 0.5 s | 9 (`af_heart`) |
| Breeze, GPU | 1,050 to 1,210 ms | 39.8 s | 5.7 |
| Mac Samantha, in the browser (fallback) | not measurable: Chrome reports a start, not a sound | | 3.3 |
| ChatGPT subscription | no speech endpoint found; the realtime voice speaks its own words and uses allowance per minute | | |

The scores are Astra's, three shuffled rounds over one sentence. No person has compared them. Whisper transcribed every voice correctly. Breeze's weights are also non-commercial. Pocket's code is MIT, its weights and the `eve` recording (VCTK speaker 361) CC BY 4.0.

## Not hearing itself
Tested in real Chrome with virtual speakers leaking into the microphone, reverb and distortion added. **Chrome's echo cancellation was not enough**: with it on, Riff interrupted itself in 2 of 4 sentences, and once heard its own voice as "add one more" and added a card. So Riff pauses at the first sound: an echo stops when Riff does, a person doesn't. After that: no false interruptions in 8 sentences with cancellation on. With it off, Riff still never took itself for a person, but paused so often that only 2 sentences fit where 4 should. `echoCancellation: "all"` isn't used, because on a Mac without system-audio permission it can silently deliver an empty microphone.

Limit: one short word ("two", "yes") said over Riff is usually too short to tell from an echo. Riff goes quiet, and you have to repeat it. Not yet tried on a real laptop's speakers.
