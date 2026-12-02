# ADR 002 · One primary window owns audio across presentations

The Command Center and Floating Companion use one BrowserWindow, document and mounted voice controller. Electron main changes native bounds and publishes a revisioned snapshot. The control panel opens separately on demand. Switching layouts never starts a microphone, recreates an AudioContext, clears a buffer or reconnects Gemini.

Main owns the provider, session identity, deadline, presentation and a public snapshot of actual capture readiness. The primary renderer acquires the microphone after explicit Start and reports readiness for the current session. Muting disables transmission. Stop releases the device. A stale readiness report cannot grant microphone permission. Subscribers register before requesting the initial snapshot and ignore older revisions.

Both windows use the in-memory partition, custom protocol, CSP, renderer sandbox and context isolation. Main authorizes a registered webContents, its top frame, exact URL and argument shape per operation. The Control Panel has a read-only preload. Only the primary receives PCM. Closing settings leaves the session running. Closing or losing the primary closes settings and ends the session. Display capture, popups, privileged actions and external navigation remain disabled.

## Windows acceptance gate

From this branch run `npm.cmd ci`, set `$env:JARVIS_DESKTOP_ENV_FILE = 'D:\Jarvis\.env'` if needed, then run `npm.cmd run desktop`. Use your usual headset.

1. Open Settings and switch modes before Start. Windows should show no microphone use.
2. Start once. Ask Jarvis to remember “cedar,” then count to twelve. During speech switch to Floating Companion, open and close Settings, and return to Command Center. Hear each number once. Check the session ID stayed the same and ask for the code word. Repeat three times.
3. Record changes in microphone frame drops, underruns, overflows and dropped playback chunks. Test manual interruption and a spoken interruption. The old reply should cease and the next question should receive a complete response.
4. Mute, switch layouts and verify mute persists. Stop and confirm Windows releases the microphone. Restart explicitly, open Settings and close the primary window. Both windows should close and the Windows microphone indicator should clear.

Record pass/fail, device type, counters and any reproducible gap. Do not record keys, audio or conversation transcripts. Synthetic smoke covers lifecycle and scheduling. Audible continuity and recall on the target laptop require Product Owner acceptance before the visual redesign.
