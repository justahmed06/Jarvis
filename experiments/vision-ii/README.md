# Operation Vision II — Live Awareness experiment

**Decision: HOLD for production.** See the [measured results](RESULTS.md). This branch forks the pending Vision I implementation at `fa10013`. The spike runs independently. Nothing under `src` imports it. Do not merge the experimental host into a release. The beta stays on manual sharing once PR #9 independently clears its own gates.

## What runs

- `awareness.cjs` models a main-owned, source-specific grant. The fixture supplies a **simulated** drawn-preview acknowledgement. Each grant binds the selected identity, session and revision, expires for activation after 60 seconds and can activate once. A running grant survives presentation changes and microphone mute. Stop revokes synchronously. Late work cannot send, and the old lease blocks replacement until its promise settles. One operation, no waiting image queue.
- Check the selected source and unlocked desktop at sampling and before send. Back off from 1 s to 2 s after 10 s of quiet and 5 s after 30 s. A speech hint bypasses quiet backoff. A 256 × 144 luminance map compares 8 × 8 tiles against the last locally submitted frame. No image history. Skip duplicates and congested, oversized or stale work. One smaller JPEG retry, 256 KiB cap and 1280 px maximum edge. A 5 s watchdog revokes hung work. The production session also rate-limits the connection.
- `bench.cjs` imports the unchanged built command and companion shells, sandbox, microphone worklet and scheduler. Chromium generates a fake microphone. A local transport stub supplies paced 20 ms silent playback buffers and counts submissions. No provider connection. Host visibility, Windows idle state, frame delivery, terminal worklet accounting and Web Audio start times are measured independently.
- `baseline` uses the same voice workload and fixture animation with capture off. `surface` reads **only** the generated BrowserWindow surface. This deliberately avoids enumerating unrelated windows through desktopCapturer. It cannot establish the cost of full desktop enumeration.
- `wgc` binds a native GraphicsCaptureItem once to the generated window. A Windows .NET Framework helper checks its parent PID and the target owner, opens a one-frame pool on demand, computes a thumbnail and encodes only on request. Raw frames stay in the helper. Framed pipes are bounded, and no image files are written. The parent shuts down the helper on revocation. The native detector microbenchmark deliberately samples the generated test window rapidly for 21 readings without a transport. It destroys the fixture between encoding and submission to verify revocation. It checks 64-byte samples in readable files up to 16 MiB under its disposable profile during capture and after close. This limited scan cannot prove physical erasure or full disk cleanliness. Source ownership checks are limited to this controlled fixture. Production should also verify the lifetime of target processes and displays. See [Microsoft's capture interop](https://learn.microsoft.com/en-us/windows/win32/api/windows.graphics.capture.interop/nn-windows-graphics-capture-interop-igraphicscaptureiteminterop) and [DXGI interface definitions](https://github.com/microsoft/windows-rs/blob/master/crates/libs/windows/src/Windows/Win32/Graphics/Dxgi/mod.rs).
- `provider.cjs` has no native capture or microphone path. It generates its own non-navigable test cards in memory. The default is an offline detector test without reading credentials. An explicitly authorized online run uses the existing LiveVoiceSession with 40 ms silent PCM, scripted questions, random status words and a harmless visual instruction. It checks current and previous words, counts interruptions, and reports aggregate usage if available. SDK queue depth is an experimental observation of an internal field. Its absence blocks the run. Local submission is not provider acknowledgement.

## Windows reproduction

From this checkout in PowerShell, with Node 24 and the locked Electron version:

```powershell
npm.cmd ci
npm.cmd run build:desktop
node --test experiments/vision-ii/regression.cjs
& ./experiments/vision-ii/build-native.ps1
node experiments/vision-ii/run.cjs provider
node experiments/vision-ii/run.cjs native-check
node experiments/vision-ii/run.cjs bench wgc --short
node experiments/vision-ii/run.cjs bench baseline --inactive
node experiments/vision-ii/run.cjs bench surface --inactive
node experiments/vision-ii/run.cjs bench wgc --inactive
```

`JARVIS_PROBE_ELECTRON` optionally names an existing matching Electron executable. The helper builds into ignored `dist`. Use an unlocked, isolated desktop and keep test windows visible. The default benchmark targets 185 s and 20 native round trips. The 15 s smoke uses two round trips. `--inactive` uses a smaller window and showInactive on restoration to avoid interrupting work. It leaves actual minimize, visibility, lock and capture checks intact. Match this setting within comparisons. The desktop host is disposable, and the fixture may show the Windows capture border.

Each run emits aggregate JSON. An interrupted run is a failure. Compare measured duration with the target, count actual transfers and check every audio counter. Electron CPU and working sets sum process samples. Report native worker CPU and memory separately. GPU uses the busiest engine summed across sampled benchmark PIDs every three seconds. Null indicates unavailable counters. The sampler itself is excluded. Capture loop maximum counts event-loop tick intervals overlapping a sample. Overall maximum includes host transitions. The 120 ms threshold remains enforced. The host reports both worklet sequence totals and audio-clock progress against wall time, since matching counters cannot detect an idle device clock. It records the old fixed Stop checkpoint and waits up to 2.5 seconds longer for actual playback completion. Buffer starts, end events and explicit cancellations are checked independently. A playback gap counts any positive scheduling discontinuity above 0.001 ms.

Online use requires a separate owner-approved run and a confirmed free-tier project. Set `JARVIS_DESKTOP_ENV_FILE` to the ignored local configuration, then use `node experiments/vision-ii/run.cjs provider --confirmed-free-tier`. Never supply credentials on the command line. One attempt only. The harness caps the run at 15 synthetic JPEGs, 15 questions, short answers and 178 s including connection setup. Stop on any quota error, socket failure, lock, interruption or turn timeout. No automatic retry. This cap precludes certifying 180 continuous seconds of provider conversation. Report that gate separately.

## Integration gate and rollback

Require an independently accepted Vision I baseline and a separate approved ADR before integration. A real live grant requires successful preview drawing and an explicit Start Sharing click, a persistent source indicator and Stop in both modes, validated primary-frame IPC, mutual exclusion with manual sharing, and no persistence. Revocation must also invalidate all pending authorization on lock, screen topology changes, session end, hidden windows and source loss. No automatic resume, no silent replacement. Native actions remain separately authorized. A visual instruction never grants permission. Stop cannot recall already transmitted images.

Repeat three matched rounds per source type on the EliteBook with up to 30 synthetic windows, separately validating display capture, protected content, mixed DPI, self-exclusion markers, sensitive-buffer disposal, temporary-storage scans, slow links, real audio and acoustic barge-in. Validate 9/10 current and 4/5 change questions, 9/10 localized changes, 95% duplicate suppression, ≥1000 ms spacing, ≤2 s p95 update latency, ≤1 s display and ≤1.5 s window capture p95, ≤120 ms capture stall, ≤150 ms Stop, zero unexpected audio losses or gaps, ≤5 CPU points, ≤10 GPU points and ≤150 MiB incremental memory. No reliance on private SDK fields for production flow control.

Rollback means stop running this experiment. There is no production switch, migration, service or persistent preference. Leave PR #9 and existing worktrees intact.
