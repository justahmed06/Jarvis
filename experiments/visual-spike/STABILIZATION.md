# Strike 1 stabilization

The separate HUD and liquid-glass experiments retain their original drawing code. Stark, Aura and Phantom are the approved appearance direction for subsequent integration. This strike changes experiment timing and evidence tooling.

## Capture and playback

The capture worklet emits 640 samples at 16 kHz and waits for one acknowledgement. Each complete 40 ms frame produced while that acknowledgement is outstanding increments the drop counter. It reports accumulated drops on the first packet after the acknowledgement. The test executes the actual worklet source and withholds the acknowledgement for five and 46 frames to verify the exact counter and recovery. The historical 46-drop run did not record per-frame timing, so the precise split between its forced stall and repeated window moves is unknown.

The first instrumented comparison identified five drops at the forced 225 ms stall on every renderer. Glass also logged 24 drops in the rapid-move phase and a 546 ms maximum acknowledgement delay. Repeated changes in drawing size could reallocate a GPU backing surface during native window reparenting. The experiment now waits for a size to hold for 200 ms before changing the backing store. CSS continues to size the same canvas throughout.

| Matched Windows retest | Steady | Forced stall | 20 native round trips | Total | Longest renderer acknowledgement |
|---|---:|---:|---:|---:|---:|
| Production baseline | 0 | 6 | 39 | 45 | 525 ms |
| HUD | 0 | 6 | 11 | 17 | 57 ms |
| Liquid glass | 0 | 5 | 9 | 14 | 46 ms |

All three scheduled 120 buffers in the stall case and 400 in the sustained playback case. The scheduled timeline had no gaps and reported zero playback underruns, dropped chunks or overflows. The same capture stream, renderer and synthetic provider connection survived the transitions. Counters include every reported microphone drop. The comparison establishes that the native transition stress can cause loss on the production baseline and that both candidates stayed below it in the matched retest. These runs used a synthetic microphone and provider.

## Frame pacing

The previous timer could issue an early draw on the next refresh and averaged roughly 54–57 fps in active states. A display-timestamp gate now accepts one frame per 33.3 ms active or 100 ms visible idle. It skips missed slots after stalls. Idle schedules fewer callbacks. Rendering uses the same geometry, shader, lights and audio-derived parameters. The evidence launcher disables Chromium's occlusion throttling to keep frame comparisons independent of other desktop windows. Native hide and minimize still suspend the experiment's loop.
