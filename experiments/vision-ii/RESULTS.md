# Vision II experiment log — 14 December 2026

HP EliteBook 840 G9, i5-1245U, Windows, Electron 45.5.0 and Node 24.13.0. Isolated branch from `fa10013fabc8225d2dd531304946acdc9fe4696c`. The installed Windows .NET Framework compiler built the helper locally. All online and offline tests used generated fixtures. The parent repository and PR #9 were left untouched.

## Preliminary observations

- Surface detector, 10/10 small code changes detected and 10/10 unchanged samples suppressed. Native one-frame-pool detector, 9/10 and 10/10 in each of two trials. Native sample plus encode p95 was 117.2 and 128.7 ms. A third native microbenchmark reproduced 9/10 and 10/10 with 85.4 ms p95, then closed the real fixture after encoding. The pending send was denied and the token could not restart it. Profile checks found no matching sample in 34 readable files during the test or in 34 after close. Two files were skipped at each checkpoint. The missed edit matters for subtle error text. No claim about arbitrary fonts, contrast, themes or protected content.
- Short native integrated smoke, 15 s, two presentation round trips, 12 submitted JPEGs, 407/407 microphone frames, 750/750 playback buffers and no scheduled gaps. Native sample p95 88.1 ms, fixture update through local submission p95 196.1 ms, minimum separation 1047.4 ms. GPU counter decoding was corrected after this smoke. No GPU result is inferred for it.
- An early 15 s surface run revoked with no visible host. A repeat delivered 409/409 microphone frames and 750/750 buffers with no gaps. The latter exceeded the 120 ms overall responsiveness target at 132.9 ms.
- Early 185 s runs continued synthetic audio after sharing had stopped. Voice-only recorded 8 gaps (882.7 ms maximum) and 3,702/3,702 captured frames delivered. Surface capture revoked after four submissions and recorded 6 gaps (893.3 ms maximum) and 3,691/3,691 frames delivered. Both saw a hidden host. These are failures, not measurements of 185 seconds of continuous visual context.
- With explicit minimize tracing, the foreground WGC run stopped at about 58 s, after 12 transitions and 35 images. It delivered 2,934 scheduled playback buffers with no gaps. Worklet produced/delivered 1,497 with zero overflow or flush, stub received 1,496. **One terminal frame remains unaccounted for.** The interrupted harness directly stopped main during teardown. The exact disposition cannot be inferred. The revised harness uses the normal Stop button and still requires exact equality.
- A corresponding foreground baseline stopped after 14 transitions. One 352 ms playback gap occurred with the document hidden, 662 ms after the native minimize event, with zero images submitted and 1,722/1,722 microphone frames. The foreground runs recorded OS input idle time of zero at minimize. This does not identify who or what minimized the window. Capture is not necessary for this failure. Transient hidden states during normal view transfers lasted only milliseconds in the same trace. A separate visibility/audio investigation is warranted before shipping.

## Non-activating host comparison

The benchmark changed only its fixture hosting policy. Command Center returns without activation at 460 × 420, and real minimize/lock invalidation remains enforced. The original production voice pipeline is unchanged.

Initial non-activating WGC attempt, 185.4 s with 20 round trips. The stub accepted 149 images for 149 changes, 14 sampled duplicates suppressed. All 4,653 microphone frames reached the stub. There were 9,250 playback starts and no scheduled gaps, but only 9,243 end events had arrived 600 ms after the feed ended. **Failed completion gate.** No assumption about the seven outstanding buffers. The harness now records the old observation point, waits at most another 2.5 s and checks both actual completions and explicit source cancellations. No change to scheduling, actual buffering, voice deadlines or gap thresholds.

| Metric | Voice only | Native window |
|---|---:|---:|
| Elapsed seconds | 185.4 | 187.9 |
| Native round trips | 20 | 20 |
| Mic produced / delivered / accepted | 4646 / 4646 / 4646 | 4531 / 4531 / 4531 |
| Playback starts / ends / cancellations | 9250 / 9250 / 0 | 9022 / 9014 / 8 |
| Ends at old cutoff / remaining audio-clock ms / extra wait ms | 9250 / -342 / 1 | 8927 / 148 / 2525 |
| Scheduled gaps | 0 | 0 |
| Longest event-loop interval, ms | 225.1 | 233.3 |
| Longest overlapping capture interval, ms | — | 179.5 |
| Max microphone ACK, ms | 204.3 | 226.2 |
| Electron process CPU, % | 1.97 | 2.03 |
| Native helper CPU, % | — | 0.30 |
| Mean working set, MiB, including worker | 598.5 | 667.2 |
| GPU busiest engine mean, % | 0.10 | 0.26 |
| Local benchmark | Fail | Fail |

The WGC comparison delivered 146 of 149 updates to the stub (7,536,526 JPEG bytes) and suppressed 13 duplicates. One pressure skip was recorded. There is no per-update classification for the other two missed changes. Capture p95 114.7 ms, change-to-local-submission p95 222.7 ms for delivered updates, minimum submission spacing 1057.2 ms. Stop returned in 5.5 ms. Incremental mean working set was 68.7 MiB. Electron plus worker CPU increased by approximately 0.36 points and busiest-engine GPU by 0.15 points. Counts include 61 native and 60 baseline GPU readings.

The baseline exceeded the overall event-loop target with full playback. WGC exceeded the threshold during a capture interval as well. Overlap alone does not prove the helper caused a stall. The 148 ms tail at the old cutoff represents already scheduled sound only. It excludes queued buffers that had not started. Of 9,250 intended buffers, 228 were never scheduled by the final cutoff and eight scheduled sources were cancelled. Worklet conservation cannot explain why fewer frames were produced than in the baseline. Matching sequence counts are insufficient evidence of continuous device time.

Third non-activating WGC run with independent clock tracing, 185.4 s and 20 round trips. One renderer, one stream and one connection. 4,656/4,656/4,656 microphone frames with no reported gaps, overflow or flush. Input clock advanced 186,200 ms over 186,202 ms between the first and last worklet readings, including setup. Output advanced 184,928 ms over 184,943 ms between first and last scheduling callbacks. All 9,250 buffers started and ended, zero cancelled. **One 52 ms scheduled gap with the document visible.** Max microphone ACK 267.6 ms, overall loop max 298.3 ms, capture overlap max 88.8 ms. This run cannot attribute the earlier slow clock or isolate the cause of the gap.

Of 166 samples, 149 were locally submitted, 15 were classified unchanged and two were skipped by the combined age/rate check. Two of 149 mutation ticks lacked an immediate submission. The same number of total submissions as mutations does not establish one-to-one comprehension. 7,727,427 JPEG bytes. Capture p95 105.1 ms, change to successful local submission p95 204.2 ms, minimum spacing 1,042.6 ms and Stop 3.2 ms. Mean Electron and worker CPU 1.94% and 0.26%, GPU 0.26% from 60 readings and combined mean working set 666.3 MiB. **Failed.**

Next investigation should correlate per-frame deadlines, voice IPC arrival, renderer pump wakeups, visibility and both hardware clocks at each gap. Keep the original 120 ms stall and zero-gap requirements. No audio scheduler changes were made.

## Bounded Gemini attempt

One authorized attempt using Gemini 3.8 Live, generated cards, text questions and silent PCM. The harness required connection setup, observable queue depth and successful local JPEG submission before asking a question. It exited at the turn-completion check. No answer score, usage total or 180 s provider result was established. The initial failure path combined connection failure and turn timeout. The exact cause and totals are unknown. Stopped without retry because quota exhaustion could not be excluded.

Subsequent changes separate timeout, provider and quota diagnostics and output only allowlisted counters and numeric close codes. These changes have offline regression coverage. There was no second online run. A three-minute total authorization cap leaves less than three minutes of visual conversation after setup. The longer acceptance gate is still open.

## Verification

- Repository regression suite 128/128 across 14 files. TypeScript checks and both production builds passed. Production audit returned zero known vulnerabilities.
- The separate Node spike suite passed 31/31. These JavaScript experiments are syntax checked and exercised separately from production TypeScript. The C# fixture helper compiled using the included build script.
- No billable change, application setting change, production capture permission change, PR update or merge. The general-purpose desktop smoke enumerates windows and displays and was excluded from this synthetic-only run. The isolated native integration tests above actually launched the built application and exercised both presentations.

## Decision

HOLD. The experiment does not authorize production continuous sharing. The unmerged Vision I corrections, real display testing on an isolated desktop, three matched rounds per source, protected windows, physical lock, disk-residue checks, flow control, live comprehension, and owner voice and acoustic interruption acceptance remain outstanding. No real desktop pixels were submitted to Gemini.
