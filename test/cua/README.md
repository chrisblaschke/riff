# Riff on Cua Driver Bench

Typed foreground tasks only. Run one suite at a time. The two local images and downloads are ready. To run the 15 multi-app trials on another worktree:

```sh
bun test/cua/run.ts ~/.cache/riff/cua/multi-$(date +%s) "$PWD" live '-cdb-'
```

For the 35 short trials use `'-(mb|ir)-'`. The third argument accepts comma-separated `sol,terra,astra` or a model id at low effort, or `live` for the automatic model and the screen preload (set `COLD=1` to skip the preload). The last argument is a regex on ids such as `terra-ir-01-r2`. Needs Docker, Bun, a fresh output directory, the usual Riff ChatGPT login and `~/.cache/riff/sky_inputs.json` (override: `SKY_INPUTS`). Stops launching trials at 40% used. No production Riff, state or Mac involved.

Rebuild with `bash test/cua/build.sh` from this checkout. Downloads live under `~/.cache/riff/cua` (override: `CUA_CACHE`). Build pins [Scale's port](https://github.com/earakely-scale/agentenv-cua-driver-bench/tree/5671ee0fb0b234da88f0727da0568c432850c8d2) and verifies its trycua lock and runtime hashes. All third-party code runs in Docker. No host mounts, credentials, network or home shared with desktops or graders. The runner allows 8 × 700 MiB short or 5 × 1800 MiB multi-app; each desktop is removed before its 512 MiB grader starts.

## What's measured

- The public Linux task prompt as typed, checked against the Skydive task modulo its system preamble and home path. No benchmark instructions in Riff's system prompt. Only mac, look, ask, wait and ignore are offered, plus read for named text files on multi-app tasks. This applies to live too: earlier live runs advertised the full tool list, then returned “No such tool” for unavailable calls. A fresh real Brain + Control from the selected checkout, no previous conversation. The model override wraps Riff's own respond; streaming and racing on checkouts supporting them. One request per trial, at most 45 model rounds or 360 s, no “continue” nudges.
- Not a Mac or a Swift test. Ubuntu 24.04, Xvfb 1920×1080, xfwm4, GTK BenchLab, or the port's Electron launchers, Chrome, Calc and GnuCash. AT-SPI for front-window control lines; 1600×900 JPEG at quality 60. XTest/xdotool foreground actions only. Command maps to Control, short text to typing, long or multiline to paste. Switching only among open windows. Menu, find and scrolling are approximations. Successful injection isn't proof the app accepted an edit. No Swift post-action verification or human review: benchmark actions are pre-approved, unlike live Riff. Skydive's bridge also approved review cards.
- Hands.swift tries AXShowAlternateUI then requires `front:true` for real hover. GTK has no equivalent action, so the latter applies. Baseline Control.run records needsFront and stops; the model must retry. Same-window native drag doesn't require front. The X11 pointer remains at the hover position (Swift silently warps home after a batch; an X warp would send a leave event). Hover dwell 650 ms, 75 ms settle after steps. X11 clicks can raise another window. Real Mac background clicks needn't, and a new `do` after a streamed step has no prior target. Reactivating the old window after an XTest click would add an artificial focus change and can dismiss dialogs, so keep the public comparison foreground-only. This layer doesn't test background use, cursor restoration, or Swift's safety guarantees.
- No model access to a command runner or grading files. The read tool only returns non-binary files named in backticks in the task. The port's real foreground sentinel and devtools hook run inside each trial. After disarm, the workspace (excluding runtime caches) and logs go to the port's grade.py and pinned evaluators in a separate container. score.ts additionally runs trycua's bench_v2.scan_events on Riff GUI calls encoded as MCP tool-use blocks. No AgentEnv orchestration, CLI wrapper, video recorder or user-typing simulation.
- Times start with an already visible screen and the typed request entering Brain.run, end when it returns. Includes provider waits, tool execution, any final words, not VM startup, grab of the initial view or grading. First = click/drag down, key or scroll dispatch, not hover, tool intent, switch, or reply. Timestamp just before injection, one per key chord or typed string, not every letter. Group consecutive presses less than 250 ms apart, measure between group starts, pool gaps (not trial medians). Skydive figures use the same grouping on the bar study's input logs; their precision differs. A blank CSV gap means fewer than two groups. Multiple fast Riff steps can count as one group; a longer remaining gap needn't imply a slower finish.
- Outputs: plan.json, append-only attempts.jsonl, per-trial trace.json, JPEGs and docker.log, scan.json and paired.csv. Inspect the raw grade and actions, not just what Riff said. `bun test/cua/score.ts DIR [REPLACEMENT_DIR ...]` recomputes paired.csv in DIR. A replacement directory supersedes its entire plan, not just better rows. Don't mix unrelated revisions.

### Timing live runs

In attempts.jsonl, each model call records its requested model, whether it had a previous response ready, the number of characters sent, and the times of connection, queuing, creation and first token relative to the same trial start as the inputs. A ready response saves the upload, not necessarily the inference. Compare changes on alternating repetitions: model startup and streaming can change by more than the difference between versions.

For long sessions, `bun test/cua/provider.ts <ISO-end-time-with-zone> >> ~/.cache/riff/provider.log` logs a warm fixed-word request every five minutes, plus one Terra comparison at startup. Times are UTC; created, token and done are milliseconds from sending each request. It uses the normal login, no desktop, and stops at 40% usage.

## 2026-12-25 baseline, no racing

[Per task and seed](short.csv). Baseline 7c5cca6 (Brain, Control, plan and astra match d17be96), Sol 6.2, Terra 6.1 and Astra 6.3 low. [Skydive](https://huggingface.co/datasets/earakely-scale/CuaDriverBench-AgentEnv) = skydive-gpt-6-1-terra-medium-2026-12-15 on macOS. All 35 seed, pass and duration fields checked against trials.parquet. Seconds, median / nearest-rank p90; all scored trials including misses.

| Agent | Correct | First | Between (n gaps) | Total |
|---|---:|---:|---:|---:|
| Skydive | 33/35 | 0.98 / 2.15 | 0.79 / 1.38 (180) | 7.90 / 10.10 |
| Riff Terra | 33/35 | 1.97 / 23.88 | 1.51 / 3.23 (56) | 6.04 / 25.25 |
| Riff Sol | 33/35 | 1.85 / 6.90 | 1.67 / 3.12 (112) | 7.92 / 30.97 |
| Riff Astra | 35/35 | 2.40 / 8.05 | 2.19 / 3.70 (89) | 10.07 / 31.72 |

Terra finished sooner on 23/35 paired trials (median paired difference −1.35 s), started sooner on just 8. On accuracy Terra alone won one, Skydive alone won one. This doesn't establish parity. These are just seven tasks. The often-quoted 0.93 s first action includes the 15 longer trials.

**Provider incident:** eight connection failures and one overload in the corrected IR-02 batch recovered via Riff's usual retries. Kept all waits, including a 109 s Terra trial. Excluding the entire IR-02 task from both sides as a sensitivity check, Terra and Skydive both got 28/30; first 1.50 / 5.78 vs 1.13 / 2.15, total 5.93 / 8.82 vs 8.20 / 10.10. No corrected median is a prediction of Mac timings.

**Failures and fixes, counted by trials:**

1. Layer: 12 initial IR-02 misses. X11 centre clicks on a named button landed on an overlapping Dismiss button after a banner appeared. Reproduced by hand. The layer now checks for a smaller button covering the centre and refuses the stale click, rather than activating through the banner. Reran the entire 15-trial task, including original passes: 15/15. Separately, one Sol IR-03 snapshot failed because the sentinel kept appending; now stop sampling after disarm. Repeated that ungraded attempt. No layer-attributed misses left in the scored set.
2. Riff: three early submits (Terra IR-04 r2/r4, Sol r4). It batched Sign up behind editing the form before a delayed consent dialog; the app ignored the premature submit. Two rejected tracking later without resubmitting. One finished without handling the dialog. Proposal: recheck for changed UI before a consequential step following an edit, then verify acceptance, never blindly resubmit.
3. Riff: one completion loop (Sol IR-03 r5). Both edits saved, then it repeatedly reopened both notes and saved again after Done, exhausting 25 rounds. Grader: last Done didn't follow the last save. Proposal: retain compact evidence across views; detect repeated unchanged transitions before repeating edits.
4. Latency only: **all 30** MB-10/11 trials paid an avoidable model round for missing front:true. New Control injects it. A separate Terra wiring smoke on fast-think 1a798bd passed MB-10 and IR-01 with racing and streamed steps. No hover retry. One IR-01 continuation lost a tool output; the other raced request succeeded. Not included above.

**Multi-app before:** only Sol r1 of each, no racing, 0/3 vs Skydive 1/3. All hit the 25-round cap. G02 reread the schedule, G03 reopened invoices, G04 cycled between Cases, Manual and Chrome. Brain kept the initial view and most recent screen, not the intervening evidence. Median / p90 first 1.53 / 1.80 vs 1.18 / 1.75, gap 1.81 / 3.97 (44) vs 0.74 / 1.64 (164), total 44.84 / 46.41 vs 57.30 / 62.30. These are stops, not faster completions.

**Platform check:** in Scale's on-board foreground rows, Claude Sonnet 5.5 with agent-desktop 1.2.0 and Claude Code 2.1.280 on both systems got 35/35 short on both; median / p90 21.20 / 28.10 s Linux vs 20.99 / 74.20 macOS. Multi-app: 4/15 vs 0/15. Terra 6.1 through Codex 0.147.0 and cua-driver got 25 vs 27 short and 1 vs 6 multi (driver versions differ: 0.38.0 vs 0.47.10). No universal platform offset.

**Audit:** manual MB-10 no-op failed and real hover + click passed. Logs under `~/.cache/riff/cua`: pilot (7 short + 3 multi Sol), short (105), fixed (15 IR-02 + one snapshot retry), wire (2 smoke). All planned attempts started and returned; one snapshot error, no refusals or provider blocks. Before fixes Sol 28/34 graded, Terra 29/35, Astra 31/35. Including replacements, Sol 41 attempts, 244 model requests (3 failed), 1,496,970 input / 7,966 output tokens; Terra 40, 145 (4), 800,945 / 5,046; Astra 40, 195 (2), 1,152,050 / 6,321. Pilot and smoke separate. ChatGPT subscription, dollar cost unavailable, limits.used last 4%. Recreate the table with `bun test/cua/score.ts ~/.cache/riff/cua/{short,fixed}`.
