# ADR 002 · One primary window owns audio across presentations

The Command Center and Floating Companion use one document and mounted voice controller. The initial implementation resized a single BrowserWindow. The frameless Companion uses a separate native BaseWindow, with the existing WebContentsView moved between the two shells. Electron main publishes a revisioned snapshot and the Control Panel opens separately on demand. Switching layouts never starts a microphone, recreates an AudioContext, clears a buffer or reconnects Gemini. Main closes the view and both shells when the primary experience closes.

Main owns the provider, session identity, deadline, presentation and a public snapshot of actual capture readiness. The primary renderer acquires the microphone after explicit Start and reports readiness for the current session. Muting disables transmission. Stop releases the device. A stale readiness report cannot grant microphone permission. Subscribers register before requesting the initial snapshot and ignore older revisions.

Both windows use an isolated Chromium partition, custom protocol, CSP, renderer sandbox and context isolation. Strike 3 persists the partition so Chromium can retain origin-scoped microphone identifiers across launches. The partition uses no HTTP cache. Main authorizes a registered webContents, its top frame, exact URL and argument shape per operation. The Control Panel can save validated preferences and read status. Only the primary receives PCM and can obtain microphone access during a consented session. Closing settings leaves the session running. Closing or losing the primary closes settings and ends the session. Renderer display capture, popups, privileged actions and external navigation remain disabled. Explicit still capture by main follows [ADR-003](ADR-003-SCREEN-AWARENESS.md).

## Audio continuity during resizing

The first physical run confirmed conversational continuity and recorded one audible hiccup with a 51 ms underrun. No microphone frames or playback chunks were dropped and the buffer did not overflow. An Electron stress case reproduced a gap with PCM already in memory by delaying the renderer for 225 ms during a native mode switch. The previous smoke used 200 ms packets. The new test uses 20 ms packets and checks the playback timestamps for gaps.

The mode control primes already buffered samples before asking main to resize the window. For 750 ms on the audio clock after each preparation, both the pump and its timer use a 650 ms scheduling horizon. The normal 150 ms horizon and 45 ms startup lead still apply. Cancellation stops the scheduled sources, removes pending PCM and clears resize protection. The existing memory and packet limits also apply during a resize. There is no waiting for more audio before changing modes.

Audio diagnostics now count underruns where PCM was already in the renderer queue and underruns where the next packet had yet to arrive at the renderer at the deadline. The latter can include delayed provider delivery or delayed IPC dispatch. Neither counter is a direct measurement of a network fault. If the queue lacks enough received audio or the renderer stalls longer than the scheduled headroom, a gap remains possible.

The pre-merge Windows trace distinguished the original 225 ms stall, which played continuously, from the later 20-round-trip failure. With the old one-shot 350 ms prime, a 410 ms renderer stall reproduced the later gap with or without a view transfer. A 410 ms main-only stall delayed capture acknowledgements while queued playback continued. In an unforced run, the renderer delayed its pump by 225 ms about 345 ms after the final round trip, when the old pump had returned to its 150 ms horizon. At that deadline 145 packets were already enqueued. A separate post-transition trace showed a 605 ms renderer gap when an ordinary stall coincided with the injected 225 ms block. The 650 ms resize horizon covers that observed interval with scheduling margin.

## Appearance and presentation

Electron main owns appearance and presentation preferences. Aura is the fresh-profile default. Stark, Aura, Phantom and Eclipse read the same voice states and measured microphone and scheduled playback levels.

The selected appearance has one canvas and one frame scheduler. A presentation change reattaches the existing canvas to the destination layout inside the same renderer. An appearance change cancels pending draw callbacks and disposes the old drawing resources, including any WebGL context. Phantom shows Canvas while the selection and presentation settle, then switches to the approved membrane shader. Canvas remains available after a context failure. Stark keeps the segmented rings and shows recent measured amplitude around its speech trace. Aura retains the original Canvas contours and gradients. Eclipse uses the Canvas2D sphere and two clipped Bézier ribbons from Phantom's transient preview in the owner recording around 21.47–21.70 seconds. Eclipse retains the reference at phase zero and adds independent ribbon motion in the shared renderer.

The shared scheduler targets 30 fps active and 10 fps idle. Native visibility and Chromium visibility suspend drawing. Reduced motion holds a static pose while accessible voice and caption state continues to update. The app honors the Windows preference initially and offers a per-run opt-in when Windows requests reduced motion. One decision controls both drawing and audio-level sampling. The audio pipeline exposes the latest unquantized level to the canvas through a ref so level updates do not require React layout updates. If display callbacks are delayed after a native move, a deadline timer can submit the next eligible frame. Backing resolution changes wait for size to settle, and sustained missed deadlines reduce resolution before reducing Phantom membrane detail.

Before an appearance change the controller primes already buffered playback using the same limit as a native resize. This preserves the scheduler's normal horizon, interruption behavior and single capture stream. It does not grant additional microphone, display or desktop permissions.

## Persistent Control Panel

Main reads a versioned preferences file under Electron `userData` and applies valid saved fields over application and environment defaults. Electron grants one Jarvis process ownership of that profile. A duplicate launch restores or focuses the active presentation in the existing process. The store serializes operations on the profile path and rejects a save if either copy has changed since it was read. Settings IPC accepts omitted fields in partial updates and rejects explicitly undefined values.

The primary file is authoritative when valid. An ordinary save atomically replaces it, then mirrors that generation to `cockpit-preferences.json.bak`. A failed primary replacement leaves the backup intact. A failed mirror leaves the committed primary active, retains the previous backup and displays a warning. A later load with a valid primary repairs a stale or missing mirror. If the primary is missing or invalid, Jarvis loads a validated backup and displays a warning. If neither copy is valid, it uses valid fields from the primary and fills in defaults.

Reset clears both copies. If the backup holds the only valid generation, Jarvis first restores it to the primary. Reset then clears the backup before replacing the primary and attempts to restore the backup if the final replacement fails. A completed Reset therefore survives recovery from either copy. A save rejected because the profile changed requires reopening Jarvis to reload it. The guards coordinate Jarvis writers. A separate program editing files mid-operation can still race with a write. Loss of both copies can require defaults. Both files exclude audio, caption content, session identifiers, diagnostics and credentials.

Voice, personality and transcription settings are copied into each new Gemini session. A preferred microphone is requested using its exact Chromium device identifier during the next explicit Start or Reconnect. The primary renderer discovers named inputs while the Control Panel is visible and the microphone is ready. This defers Chromium media-device services until the panel can show permitted device names. If a saved input is unavailable, the app asks the user to select another device or explicitly choose Windows default. Opening settings, resetting preferences and switching presentations leave the current capture stream connected.

The voice renderer reports validated diagnostic fields when the Control Panel is visible. It uses existing audio diagnostic events and renderer state changes. The settings window cannot start or stop a session, publish PCM or request capture.

## Windows acceptance gate

**Passed on the EliteBook at `bbb1209`.** The Product Owner confirmed that Jarvis kept speaking uninterrupted across mode switches and correctly recalled the code word in the same conversation. The acceptance report did not include diagnostic counters.


From this branch run `npm.cmd ci`, set `$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'` if needed, then run `npm.cmd run desktop`. Use your usual headset.

1. Open Settings and switch modes before Start. Windows should show no microphone use.
2. Start once. Ask Jarvis to remember “cedar,” then count to twelve. During speech switch to Floating Companion, open and close Settings, and return to Command Center. Hear each number once. Check the session ID stayed the same and ask for the code word. Repeat three times.
3. Repeat with at least ten switches during longer replies, including both directions. Report the two underrun counters, longest underrun, dropped microphone frames, overflows and dropped playback chunks. Test manual interruption and a spoken interruption. The old reply should cease and the next question should receive a complete response.
4. Mute, switch layouts and verify mute persists. Stop and confirm Windows releases the microphone. Restart explicitly, open Settings and close the primary window. Both windows should close and the Windows microphone indicator should clear.

Record pass/fail, device type, counters and any reproducible gap. Do not record keys, audio or conversation transcripts. Synthetic smoke covers lifecycle and scheduling. Audible continuity and recall on the target laptop require Product Owner acceptance before the visual redesign.
