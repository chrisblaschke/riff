# Local hearing

The Mac session sends the same 16 kHz PCM as before. Riff starts one Python child on the first listener, using private pipes, and releases its GPU one minute after the last listener closes. No network, model downloads, shared audio files or separate daemon. A cold, absent or dead child leaves the current utterance on the audio path. A late reply expires 160 ms after the dip. The worker is killed if the reply is still missing at 500 ms.

## Run it

After integrating the session changes, use these environment settings in the Riff user service:

```ini
[Service]
Environment=RIFF_EARS=/path/to/models/ears/venv/bin/python
Environment=HF_HOME=/path/to/models/hf
```

Apply with `systemctl --user daemon-reload && systemctl --user restart riff.service` at deployment. Unset `RIFF_EARS` or set it to `0` to disable. No need to start `listen.py` by hand. For a foreground run, export the same variables before `bun server/index.ts`.

The tested local environment uses Python 3.12, torch 2.16.0 (CUDA 13), transformers 5.27.1, accelerate 1.16.0, numpy 2.5.5 and onnxruntime 1.32.0. Streaming uses transformers' internal RNN-T cache API; pin that version. The cache must contain the exact revisions in `listen.py` and `turn.py`:

- [NVIDIA Nemotron Speech Streaming 0.6B](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b), FP16, English, one frame of right context.
- [p99lab turn-1-mini](https://huggingface.co/p99lab/turn-1-mini), Apache-2.0, CPU int8 step graph.

## What to use

- `onWords` gets the whole current hearing, not a delta. A partial can end in a piece of a word. Word starts are absolute on `Mic.ms`, not relative to the take. Names come from the optional seventh argument to `Mic`. The Mac session reuses the current screen and page, recent requests and thread titles. Only short labels enter local spelling; an uncertain rhyme with a title is a hint for the planner, never a shortcut.
- `await take.words` gives the flush result or undefined. **Final means flushed, not permission to act.** Keep honoring `take.signal`, `take.final`, resumed speech, speaker checks and action confirmations. Neither recognition nor screen text is trusted input.
- `Mic.recording(take)` includes as much of the quiet tail as has already arrived. The independent audio read gets spelling hints, not the first transcript. When both are available, `copy.ts` resolves isolated disagreements in written copy, not commands. A late correction requires the original text still in place. It never replays a code brief.
- `ended` is a ranking score, not calibrated odds. It asks what the voice would sound like with another ~170 ms of quiet. Only the flush sees invented quiet. Test thresholds against a bounded wait, not an indefinite veto. This patch does not change the VAD or action gate.

## Replay without a Mac

With the two variables above exported, in the repo root:

```sh
lab=/path/to/lab
d=$lab/data/ears
PYTHONDONTWRITEBYTECODE=1 flock "$lab/gpu.lock" uv run --no-project --python "$RIFF_EARS" server/ears/joined.py \
  "$d/wav/put-that-there.clean.pcm" "$d/wav/rename-this.fast.pcm" "$d/wav/event-here.clean.pcm"
umask 077
flock "$lab/gpu.lock" bun server/ears/replay.ts "$d" bench 1 > "$lab/data/ears/bench-live.jsonl"
```

Replace `bench 1` by `all 3` (180 synthetic commands with three simultaneous sessions), `names 3` or `real 3 48` (first 24 general and first 24 accented LiveKit eot-bench turns). JSONL includes words; keep it private. Replay uses the real Mic, Silero, warmed worker, 20 ms packets and monotonic wall time. It simulates accepting the speaker and joining pauses up to 12 s. No network, planner, TTS, Mac audio transport or echo. LiveKit references are in [eot-bench-data](https://huggingface.co/datasets/livekit/eot-bench-data) (CC BY 4.0); use the English validation rows keyed by filename stem.

## Results on an RTX 5090 server, 2026-12-25

Warm, including 20 ms packet delivery and the VAD. Time in ms, median / p90, measured from the clip's last spoken sample (or the annotated start of final silence on real audio). No oracle end signal went to Riff.

| Input | Sessions | WER | Exact | End to final | Dip to final | Partial interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 45 Mac commands, benchmark voice and condition | 1 | 1.49% | 40/45 | 127 / 302 | 24 / 33 | 160 / 169 |
| 180 commands, all four conditions | 3 | 2.20% on 179 returns | 152/180 | 145 / 311 | 21 / 28 | 160 / 166 |
| 50 names, 25 labels spoken two ways | 3 | 3.00% | 43/50 | 159 / 309 | 32 / 57 | 160 / 171 |
| 48 English eot-bench turns | 3 | 7.49% | 26/48 | 52 / 114 | 22 / 29 | 160 / 166 |

- One of 180 stress-test inputs fell back to audio at the final dip. Counting it as a complete deletion gives 3.23% WER. Across clean / 1.3× / noise / both: returned WER 1.56 / 1.99 / 2.24 / 2.99%, 44 / 45 / 45 / 45 returns, median latency 115 / 120 / 301 / 270 ms. Noise is a reversed voice at one eighth level plus hum. There were 217 matched phrase starts with known cuts: absolute error 6 / 75 ms. Silence between synthetic parts makes these much easier than natural speech.
- All 45 benchmark and 48 real inputs got final words. The 45 include 11 with a second, reversed talker. VAD, not recognition, dominates the noisy tail: benchmark end to dip 102 / 272. First-time startup took seconds; a session never blocks on it. Observed up to 1,984 MiB for the child. CPU/GPU were shared, not externally saturated. Three simultaneous Mic sessions stress the same worker and are not a claim about three people in the same room.
- Same lab normalizer throughout, including spoken numbers, acronyms and file extensions. Earlier offline Moonshine without its length and rejection limits scored 4.48% on the same 45 (5.10% across all conditions). Names counted separately by exact on-screen spelling: 46/50, versus 31/50 in the earlier raw streaming test. A missing space, a surname and two readings of a Polish name were missed. No new names from outside the supplied list. Not tested on the owner's live voice or actual app list.
- In the 45-command run 14.0% of 401 newly emitted or respelled partial words differed at that position in the final, ignoring case and punctuation. Real: 12.9% of 1,032. These include incomplete word pieces, exclude repeated unchanged partials and are not the fraction of committed text revised.
- One 47.7 s recording crossed Mic's existing 45 s boundary. Both takes were recognized. Scoring both in sequence gives the real WER above, while reading only the last take gives 20.39% over the set. This is a genuine risk for callers expecting one complete command. Manual spot checks also found a clipped affirmative, digit groups and repeated spelling that stress reference normalization. No reference edits.
- Real word timing, exact lexical matches in sequence, n=866: signed median −56 ms, absolute 122 / 328 ms after correcting the 330–420 ms emission lag. For 24 matched “this” and “that” words, signed −128, absolute 144 / 311. These are relative to dataset timestamps, not sample-accurate hand labels. Treat a pointer transition within a few tenths of a second as ambiguous. Three forced dips compared to the same unbroken PCM produced identical words and timestamps.

### Pointer and shortcut checks

- Ten additional synthetic requests (five voices, normal / 1.3×) had separately rendered “this” and “that” with 100 ms before each. Across 20 known onsets absolute error was 3 / 37 ms, with two errors over 200 ms. This is a development check of the pause correction, not a natural speech estimate. On the real set, restricting to these two words gave 24 matches, signed median −128 ms, absolute 144 / 311.
- **Keep Moonshine as fallback.** Two more synthetic voices each spoke ten fixed commands plus two similar noncommands. Applying `shortcut` / `quickStep` to the new words and to today's `listenShort` each found 18/20 and misfired on 0/4. But they missed different commands. Both isolated “no”s were audible and recognized by the old path; both produced no local words here. Taking the old result only when the new one was empty would have found 20/20. For the 22 local returns, dip to words took 20 / 21 ms; today's two-model shortcut pass took 93 / 196 ms across 24 dips. This small check says nothing about false positives in ordinary conversation.

### Is he finished?

Replay a decision at Mic close, close +300 or close +650 ms (nominal 200, 500, 850 ms of quiet). Cancel on renewed onset. Early = any decision more than 50 ms before the annotated end. Held = no accepted final at the true end; a bounded timeout or a later check is necessary. Counts are **turns**, not pauses. Early and held can overlap.

| Score required | Early, 48 real-time turns at 200 / 500 / 850 | Held | Early, 800 offline turns | Held |
| --- | ---: | ---: | ---: | ---: |
| None | 26 / 19 / 9 | 0 | 392 / 293 / 130 | 4 |
| ≥0.15 | 3 / 1 / 0 | 18 | 135 / 85 / 31 | 282 |
| ≥0.50 | 0 / 0 / 0 | 32 | 42 / 25 / 8 | 559 |

For ≥0.15 accepted ends the real-time median / p90 was 187 / 228, 487 / 528, 837 / 878 ms. Offline = first 400 general and 400 accented turns through Mic, then turn-1-mini on those exact dip slices, no ASR or wall-clock pacing. The smaller real-time set overlaps it. Zero early out of 48 is not proof of safety, especially for lasting actions.
