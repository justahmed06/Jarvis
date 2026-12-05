# Cinematic cockpit acceptance

The Command Center and Floating Companion share one session and use the same controls. The orb derives its state from capture readiness, provider activity, mute and the local playback timeline. It samples audio levels locally at up to 25 Hz while connected and visible. Idle and disconnected views have no animation loop. Reduced motion removes level-driven movement and animated flow while retaining state labels.

Gemini Live output transcription provides progressive model reply captions. Text is bounded to 4,000 UTF-16 code units per turn, cleared on interruption and session end, and kept only in memory. Captions can arrive ahead of the audible response. If the provider sends no caption, the session and activity counts remain available. To opt out, set `JARVIS_LIVE_CAPTIONS=0` before launching or add it to the existing desktop environment file. [Google Live documentation](https://aistudio.google.com/docs/live-api/capabilities#audio-transcription)

## Automated evidence

Unit coverage includes caption configuration, ordered fragments, bounds, interruption and obsolete session events. Native Electron smoke uses a synthetic microphone and provider. It checks state changes, nonzero playback levels, reduced motion, caption expansion during mode switching and clearing on interruption. The 225 ms renderer stall case verifies a continuous scheduled timeline, all 120 output buffers and one capture stream and provider connection. These checks exercise scheduling and UI behavior without sending audio to Gemini.

## Performance sample

Three idle launches per build on the same Windows host, each with a fresh Electron profile. Startup was measured from loading the desktop main module to the first actionable voice view. CPU is the median of three run averages, each based on five samples 600 ms apart. Working set sums Electron process working sets and can count shared pages more than once. These short observational samples do not establish sustained or active-call performance.

| Median | Merged main `0453a3a` | Cinematic build |
| --- | ---: | ---: |
| Startup to controls | 382 ms | 369 ms |
| Idle process CPU | 0.26% | 0.14% |
| Idle aggregate working set | 372 MiB | 390 MiB |
| Renderer JS, raw / gzip | 237.58 / 74.13 kB | 253.18 / 78.31 kB |

The first baseline launch took 4,341 ms. Subsequent baseline launches took 382 ms and 319 ms. The cinematic launches took 369 ms, 358 ms and 371 ms. Active-call CPU, GPU usage and extended hardware profiling remain unmeasured.

## EliteBook acceptance

1. Run `npm.cmd ci` and `npm.cmd run desktop` from the PR branch on Windows. If needed, set `$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'` before launching. Open and close Live Context, switch both modes and drag the Companion by its Windows title bar. Verify the Command Center button in the content header still works. Verify Windows shows no microphone use before **Start voice**.
2. Start voice with your headset. Ask Jarvis to remember “cedar,” then count to twelve. Verify **Listening**, **Processing** when the provider reports it, and **Speaking** during audio. Open **Reply captions** in Companion and watch the real response appear. Switch repeatedly in both directions mid-reply. Verify the full count, the same session ID and correct recall.
3. Interrupt a reply, confirm audio and its caption clear, then ask a new question. Mute, switch modes and confirm mute persists. Press **Stop** and verify Windows releases the microphone and session captions clear.
4. Disable Windows animation effects and rerun a reply. Check the orb is static and status still updates. Use Tab, Enter and Space to navigate controls. Record gaps or unexpected behavior with the Audio diagnostics counters, device names and display scale. Keep keys, recordings and transcripts out of the report.
