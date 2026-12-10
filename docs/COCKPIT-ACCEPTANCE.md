# Cinematic cockpit acceptance

The native Command Center and frameless Companion share one sandboxed WebContentsView. Each presentation change moves that existing view between native windows without navigation or restarting the shared voice controller. The Companion opens without requesting focus. Expand for voice controls and captions, click the pin to toggle always-on-top, drag the custom top surface, and use the labeled restore or close button. Close ends the session and shuts down both shells. Pinning and expansion are saved preferences.

Use **Appearance** in the Command Center toolbar, the expanded Companion or the Control Panel. Stark draws segmented HUD rings and a radial amplitude history. Aura animates the original luminous gradients and contours. Phantom renders dark translucent membranes with a Canvas fallback. Eclipse animates the dark navy sphere and two clipped ribbons visible briefly in the owner recording. Aura is the fresh-profile default. The selected appearance follows the Companion and survives application restart.

The Command Center opens with the visual centered and Live Context closed. Use **Live Context** in the toolbar to expand captions, session information and audio diagnostics. The same controls and captions are available after expanding the Companion.

Capture readiness, provider activity, mute and the local playback timeline drive every appearance. The visual pipeline samples local levels at up to 25 Hz. Active drawing targets 30 fps and visible idle targets 10 fps. Hidden windows suspend visual work. A disconnected session keeps a dormant pose. **System default** follows Windows animation effects. **Enabled** and **Reduced motion** override it inside Jarvis. Status labels and captions remain active in either mode.

Gemini Live output transcription provides progressive model reply captions. Text is bounded to 4,000 UTF-16 code units per turn, cleared on interruption and session end, and kept only in memory. Captions can arrive ahead of the audible response. Turn captions off or on in the Control Panel. Display changes apply immediately. A session started with captions off cannot request transcription until the next explicit connection. `JARVIS_LIVE_CAPTIONS=0` remains the environment default for profiles without a saved captions preference. [Google Live documentation](https://aistudio.google.com/docs/live-api/capabilities#audio-transcription)

## Automated evidence

Unit coverage includes preference persistence and validation, caption configuration, ordered fragments, bounds, interruption and obsolete session events. Native Electron smoke uses a synthetic microphone and provider. It checks all eight appearance and presentation combinations, one canvas across native moves, state-driven drawing, real native minimize, reduced motion, caption continuity and clearing on interruption, and Phantom’s failure paths. It compares the original preview and the Eclipse still pose pixel for pixel. It also checks that the renderer process and WebContents survive the move, the Companion is frameless and can be pinned, and closing it disposes both windows. A 225 ms stall runs against 120 output buffers. A separate sustained reply runs against 400 buffers with repeated native and appearance changes. These checks exercise scheduling and UI behavior without sending audio to Gemini.

## Live visual evidence

The Windows host reported reduced motion, which the production canvas respected at launch. After opting into motion, the production app drew Listening, Processing and Speaking for Stark, Aura and Phantom during three genuine Gemini Live replies. The test fed locally generated spoken prompts through Chromium’s audio test device. It used one capture stream, one Gemini session and the same renderer through the native window moves. Phantom used WebGL while speaking. The run logged one 56 ms underrun classified as late audio, 15 dropped test-input frames, zero dropped playback chunks and zero overflows. Physical microphone retesting remains an owner acceptance step.

Under 85–99% host CPU use, the 20-round-trip stress test produced sustained playback gaps on both the previous `76d29d4` head and the visual correction. The maximum scheduled gaps in the matched runs were 271 ms and 261 ms, respectively. Both still completed the separate 225 ms single-stall case without a scheduled gap. The matched stress case keeps its zero-gap assertion.

### Reproduce the traced audio stress

From the Jarvis worktree on Windows, run `npm.cmd run build:desktop` first. The trace builder then replaces the local desktop renderer build with a test-only instrumented bundle. Chromium uses its synthetic microphone, and the smoke harness supplies 20 ms PCM packets without opening Gemini. The second reply contains 400 packets and runs through 20 native round trips. The optional replay inserts an additional 410 ms renderer stall at round trip seven, separate from the original 225 ms case.

```powershell
node scripts/build-audio-stress.mjs
$env:JARVIS_SPIKE_SMOKE = 'integrated'
$env:JARVIS_AUDIO_TRACE = Join-Path (Get-Location) 'dist/audio-stress.json'
$env:JARVIS_AUDIO_REPLAY_STALL_MS = '410'
npm.cmd run test:desktop
Remove-Item Env:JARVIS_SPIKE_SMOKE, Env:JARVIS_AUDIO_TRACE, Env:JARVIS_AUDIO_REPLAY_STALL_MS
npm.cmd run build:desktop
```

Set `JARVIS_AUDIO_REPLAY_STALL_MS=0` for unforced playback. Set `JARVIS_AUDIO_REPLAY_AFTER_MOVES=1` and the stall duration to `225` to replay a renderer stall 200 ms after the 20th round trip. Set `JARVIS_AUDIO_SKIP_TRANSFERS=1` to omit the sustained native round trips. With transfers omitted, `JARVIS_AUDIO_REPLAY_THREAD=main` puts the injected stall on Electron’s main thread.

The traced 410 ms renderer replay produced a 104 ms scheduled gap at `76d29d4` and a 111 ms gap at `7c5c1fc`. With the final resize protection the same replay completed all 520 buffers with zero scheduled gaps, underruns, playback drops or overflows. A separate 225 ms replay 200 ms after the round trips also completed with zero gaps on the fix. Synthetic microphone frame drops remain possible during a forced stall. Physical headset and microphone acceptance remains with the owner.

For a comparison with `76d29d4` or `7c5c1fc`, build that source in a separate checkout and run `node scripts/build-audio-stress.mjs <prior-checkout>` from this branch. Use the smoke harness from `7783c62` for pre-Strike 3 IPC and visual controls, and write each trace to its own output path. The trace includes enqueue and audio-clock deadlines, capture acknowledgements, IPC and native transition timing, and event-loop gaps. It contains timing and counts only.

## Reproduce Windows performance

Build the production desktop app and run the same synthetic workload three times. Each round measures the production canvas in both presentations for each appearance. Keep the host display awake and avoid covering or manually interacting with the benchmark window. Use `JARVIS_BENCHMARK_PANEL=1` to add matched Aura samples with the Control Panel open. Set `JARVIS_BENCHMARK_FOREGROUND=1` on both builds to keep their benchmark windows above other desktop windows. Use `JARVIS_SMOKE_BUILD` to point to an isolated baseline build directory containing `desktop-main` and `desktop-renderer`.

```powershell
npm.cmd run build:desktop
$env:JARVIS_APPEARANCE_BENCHMARK = '20'
$env:JARVIS_APPEARANCE_REPORT = 'my-strike3-benchmark.ndjson'
for ($round = 1; $round -le 3; $round++) {
  $env:JARVIS_APPEARANCE_ROUND = "$round"
  npm.cmd run test:desktop
  if ($LASTEXITCODE) { break }
}
Remove-Item Env:JARVIS_APPEARANCE_BENCHMARK, Env:JARVIS_APPEARANCE_REPORT, Env:JARVIS_APPEARANCE_ROUND
```

The benchmark reports frame intervals and Electron process CPU, GPU and working set in `dist/appearance-evidence`. It keeps the synthetic provider ahead of the audio clock despite Windows timer drift. Set `JARVIS_SPIKE_SMOKE=integrated` for the instrumented 20-round-trip continuity comparison. Its worklet trace keeps the microphone loss observed during the forced stall separate from steady capture and native moves.

For comparisons on an occluded test desktop, run both builds with `JARVIS_BENCHMARK_CONTROL_VISIBILITY=1`. The benchmark then holds the visual input visible and disables Chromium background throttling for the test view. Record this mode with the results. Use the separate native smoke test to verify actual minimize, restore and hidden rendering behavior.

## Earlier idle-only performance sample

Three idle launches per build on the same Windows host, each with a fresh Electron profile. Startup was measured from loading the desktop main module to the first actionable voice view. CPU is the median of three run averages, each based on five samples 600 ms apart. Working set sums Electron process working sets and can count shared pages more than once. These short observational samples do not establish sustained or active-call performance.

| Median | Merged main `0453a3a` | Cinematic build |
| --- | ---: | ---: |
| Startup to controls | 382 ms | 369 ms |
| Idle process CPU | 0.26% | 0.14% |
| Idle aggregate working set | 372 MiB | 390 MiB |
| Renderer JS, raw / gzip | 237.58 / 74.13 kB | 253.18 / 78.31 kB |

The first baseline launch took 4,341 ms. Subsequent baseline launches took 382 ms and 319 ms. The cinematic launches took 369 ms, 358 ms and 371 ms. This sample covers idle only.

## EliteBook acceptance

**Strike 3 physical acceptance passed.** The Product Owner confirmed all six physical checks for PR #7. The owner report supplied no diagnostic counters.

## Preferences hotfix regression

On the Strike 3 merge, the new tests reproduced a stale store silently replacing another store's save, the first saved appearance falling back to Aura after file corruption, and Reset restoring discarded instructions and an old microphone when the primary was corrupt or missing. A settings patch with an explicitly undefined voice also passed validation. The hotfix covers stale and competing writers, recovery after corruption or missing files, repeated Reset, and failures during primary and backup replacement. The native smoke launches a second Jarvis process against the same isolated profile during an active synthetic call and checks that the original renderer, capture stream and provider session survive.

## Repeat physical acceptance

Minor barge-in latency remains a known issue for future audio refinement. Forced-stall synthetic microphone drops vary across runs. The scripted Gemini run recorded one 62 ms late-audio underrun and zero playback drops. Five active benchmark samples for other appearances exceeded the 40 ms target, peaking at 41.5 ms. The active Control Panel also had a higher median working set than the baseline.

To repeat physical acceptance on the EliteBook:

1. Run `npm.cmd ci` and `npm.cmd run desktop` from the PR branch on Windows. If needed, set `$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'` before launching. Open the Control Panel and verify Windows shows no microphone use before **Start voice**. Try all four appearances in both windows using Tab and arrow keys. Drag the Companion by the custom surface and check expand, restore, close and pinning.
2. Start voice with your headset. Select it in the Control Panel once Windows exposes the named inputs. Ask Jarvis to remember “cedar,” then count to twelve. Verify **Listening**, **Processing** when the provider reports it, and **Speaking** during audio. Switch appearances and presentations mid-reply. Verify the complete count, progressive captions, the same session ID and correct recall. Check Eclipse's two recognizable ribbons and their response to actual speech in both sizes.
3. Interrupt a reply, confirm audio and its caption clear, then ask a new question. Mute, switch modes and confirm mute persists. Press **Stop** and verify Windows releases the microphone and session captions clear.
4. Select a voice and a personality while connected, then confirm they apply on the next explicit session. Try the three motion policies after turning off Windows animation effects. Minimize during a reply and restore at the current voice state. Close and reopen Jarvis to confirm preferences persist and the microphone stays off. Unplug the saved headset and verify Jarvis asks you to choose an input. Check recovery using **Use Windows default**, then explicitly reconnect. Record gaps, barge-in latency or unexpected behavior with the Audio diagnostics counters, device names and display scale. Keep keys and transcripts out of the report.
