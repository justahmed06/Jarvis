# Operation Vision corrective review

PR #9 remains a draft pending independent re-review and owner acceptance. Baseline `482dd75`, reviewed head `60ae770`. No new dependencies, capture permissions, tools, credentials or provider changes.

## Remediation matrix

| Review item | Correction | Verification |
| --- | --- | --- |
| P1-01 Preview | Disable Share through retrieval and decode. Main checks preview fetch, current revision and one-use random grant. Remount revokes the old grant. | Invalid and stale grants, replay, failed decode, disabled click, retry and presentation round trip. |
| P1-02 Microphone | Six preallocated frames behind one in-flight acknowledgement. Preserve drop reporting when full. Split native enumeration, yield for voice IPC and use the planned 1024 px window request. | Worklet replay, overflow and epoch tests. Native smoke checks 400 paced buffers and microphone counts while actually sharing. |
| P1-03 Reused native operation | Keep the native lease until the actual promise settles. Deny overlap even after logical cancellation, timeout or restart. | Three deferred-promise regression cases and late result rejection. |
| P2-01 Exclusion | Wait for Windows composition, guard panel creation and restore each prior flag independently. | Restoration error, retry and pre-existing protection tests. Optional interactive marker probe. |
| P2-02 Lock | Invalidate local state on lock, deny new requests, require new selection after unlock. | Unit, simulated Electron lock notification. Real lock remains an owner check. |
| P2-03 Retention | One selected JPEG. Discard prior pixels on replacement, preserve metadata on Cancel, actively expire offers. | Exact deadline, timer expiry, replacement cancellation and Clear. |
| P2-04 Rate | Enforce one image per second per connection with a monotonic clock. No automatic retry. | 999/1000 ms boundary and grant replacement tests. |
| P2-05 Identity | Compare current exclusion set, source identifier, original title and display identifier. | Changed ownership and title tests. |
| P2-06 Logs | Do not include unrelated window names in assertion errors. | Regression checks and sanitized smoke output. |
| P3 Picker | Cancel a picker when leaving Command Center. Preserve a pending review with a fresh revision. | Transition tests and native remount. |
| P3 Deadline | Check a single deadline across settling, enumeration and conversion. | Synchronous delay, asynchronous timeout and lock during settling. |
| P3 Transport | Align AC10 with fail-closed ADR-003. Failed validation or throttle preserves voice. A thrown SDK transport error explicitly closes it. | Mock transport failure and recovery tests. |

## Reproduction

Run `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`, `npm.cmd run build:desktop`, `npm.cmd run test:desktop` and `npm.cmd audit --omit=dev --audit-level=high`. For a single unlocked display, set `$env:JARVIS_VISION_PROBE='1'` before smoke to measure the synthetic magenta patch in the desktop before, inside the reviewed production capture and after protection. This test enumerates local desktop pixels. Its provider is an offline stub. The marker check requires an unobstructed Command Center.

The separate live probe uses `capture-probe.cjs --fixtures-only` and `live-probe.mjs` with the same fresh output directory. Only synthetic stills and silent PCM go to Gemini. See [sanitized evidence](../experiments/vision-spike/results/corrective.json). Text interruption cannot establish acoustic barge-in latency.

## Performance decision and limitations

The original 156 ms stall can lose 80–120 ms of microphone audio. Test the real worklet by withholding acknowledgements for 0, 37, 109, 120 and 156 ms starting 200 ms into a one-second input, shifting the start by 0–39 ms. The merged and reviewed worklets each lost 116 of 1,000 frames across the 156 ms alignments. The corrected version lost zero. The historical tests now assert conservation across the six-slot queue and still require exact overflow accounting for five and 46 lost frames.

The first integrated runs still exceeded AC2. Smaller window thumbnails and yielding helped but did not isolate the display path. The 30-window instrumented run showed up to 149 ms inside native screen enumeration versus 24 ms in the conversion phase. [Electron's Windows capturer](https://github.com/electron/electron/blob/v45.5.0/shell/browser/api/electron_api_desktop_capturer.cc#L318-L326) checks DirectX availability synchronously. Disabling the [Chromium DirectXCapturer feature](https://github.com/chromium/chromium/blob/main/content/public/browser/desktop_capture.cc#L48-L61) selects the built-in Windows fallback for this application. No permission, GPU rendering or provider change is needed. This flag is Chromium-specific. Recheck exclusion, protected windows, mixed scaling, image clarity, performance and audio on Electron upgrades.

After the desktop build, run `node_modules\.bin\electron.cmd experiments/vision-spike/gate-c.cjs --thirty` on one unlocked display. The probe adds small inactive windows until 30 are enumerated and never sends images. Three capture-only rounds on the EliteBook produced maximum main-loop delays of 24.6, 24.9 and 36.2 ms versus 155.1, 159.8 and 141.4 ms with DirectX enabled. Each corrected round showed 256 / 0 / 256 marker pixels. The three-sample nearest-rank p95 was 343 ms for windows and 386 ms for screens. This is a small sample, not sustained workload evidence.

The integrated native smoke passed once with the production setting. It delivered 202 of 202 synthetic microphone packets during a 400-buffer reply, with zero recorded drops, scheduled gaps, underruns or overflows. Maximum ACK time was 6 ms. Main averaged 11% of one CPU core and peaked at 234 MiB RSS during that phase. Two subsequent integrated runs failed before the paced measurement because the synthetic target was minimized and the picker returned to idle. Keep the repeatability gate open. The smoke checks image extensions in the disposable profile. It does not prove absence of every possible temporary file, OS-level caching or memory copies. Check the temp directory separately during acceptance.

## Remaining acceptance

Repeat [physical acceptance](VISION-ACCEPTANCE.md) on the owner's headset and speakers. Test the second display, mixed DPI, protected content, locking during capture, a busy desktop and a three-minute spoken conversation. A grant is an acknowledgement from the bundled renderer. Future native actions require separate user approval in a trusted boundary. The provider cannot be made to forget a previous frame through local Clear.
