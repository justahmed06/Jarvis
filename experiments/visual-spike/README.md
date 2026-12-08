# Jarvis visual rendering experiments

From the Jarvis checkout with its dependencies installed, launch one study at a time.

```powershell
npm.cmd run spike:hud
npm.cmd run spike:glass
```

Both launch a separate Electron app. The lab runs offline with a sandboxed renderer, denies media permissions and uses an in-memory, generated six-second PCM loop. No API key is needed. The study starts idle and silent. Windows animation preferences apply automatically.

## Owner walkthrough

1. Look at idle, then choose **Listening** and press **Play fixture**. Listen for the single pulses, the held tone, the sequence of speech-like bursts and the silent tail. **Speaking** uses the identical signal for comparison. In the HUD, turn **Rings** and **Speech trace** off individually. Angular positions represent recent amplitude samples.
2. In the glass study, watch the foreground and rear folds travel through one another. Press **Show context** to move the visual into the corner. Check whether the brightest fold and rim remain distinguishable at the smaller size.
3. With the fixture playing, press **Float**, then **＋** for controls. Pin the Companion, switch to another app, drag the exposed background, and restore with **↗**. The compact **×** closes the entire lab. Keyboard focus indicators and accessible button names also work in the native overlay.
4. Compare **Pause fixture**, **Restart**, **Interrupt**, **Processing** and **Dormant**. Interruption clears audio and the trace. Select **reduced** under Motion for static state poses. Use **low** for reduced resolution and detail, or **fallback** for the Canvas glass treatment.
5. Record a decision for each experiment. For the HUD, judge whether individual syllables and silence are legible independently of ring motion. For glass, judge translucency, crossings and compact-size legibility in motion. Approve the desired combination before any production integration.

## Verification

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run build:desktop
npm.cmd run test:desktop
npm.cmd audit --omit=dev --audit-level=high
npm.cmd run build:spike
node_modules/.bin/electron.cmd experiments/visual-spike/host.cjs hud --verify
node_modules/.bin/electron.cmd experiments/visual-spike/host.cjs glass --verify
node_modules/.bin/vite.cmd build --config experiments/visual-spike/smoke.config.mjs
foreach ($variant in 'baseline','hud','glass') {
  $env:JARVIS_SPIKE_SMOKE=$variant
  npm.cmd run test:desktop
  if ($LASTEXITCODE) { break }
}
Remove-Item Env:JARVIS_SPIKE_SMOKE
```

The native lab checks visibility, fixture playback and renderer identity across shell changes. Glass also tests forced WebGL loss and initialization failure. The optional production smoke adapter draws the candidate alongside the production orb while the existing synthetic provider and capture stream are active. It checks a 225 ms stall with 120 playback buffers and a separate 20-round-trip case during sustained playback with 400 buffers. The smoke logs timestamp phase boundaries, incoming worklet drops and renderer acknowledgement delays. Compare matching runs with `node experiments/visual-spike/audio-summary.mjs <baseline log> <hud log> <glass log>`. The worklet has one outstanding 40 ms frame. Delayed acknowledgement reproduces the loss at the original worklet, and the comparison reports forced-stall loss separately from ordinary capture and window moves.

## Windows benchmark

```powershell
./experiments/visual-spike/benchmark.ps1
node experiments/visual-spike/summarize.mjs
```

Run on an otherwise quiet desktop with the display awake. The script rotates launch order across three rounds. Each process measures idle and speaking in both sizes, with 10 seconds of warm-up and 60 seconds of measurement per cell. The baseline imports the actual production orb into the same host. All candidates receive the same audio-clock fixture. Evidence mode requests ordinary motion from Chromium so machines with reduced motion enabled still exercise animation. Interactive mode honors Windows settings.

Raw samples are appended to `dist/spike-evidence/benchmark.ndjson`. CPU aggregates per-process cumulative time as a percentage of one logical core. Working sets are averaged per PID and can double-count shared pages. GPU utilization is the mean of one-second Windows samples of the named Electron GPU PID's busiest engine. Long frames exceed 50 ms while speaking or 150 ms while idle. Draw intervals measure JS submissions, not display scan-out. Aggregate results are medians of the three trial summaries. The frame target is 30 fps active with p95 at or below 40 ms, and 8–12 fps in visible idle.

Set `JARVIS_SPIKE_REPORT` to an absolute file path to store a fresh benchmark alongside previous data. Pass that path to the summarizer. Keep the study uncovered during measurement. The host prevents display sleep during each run.

## Recordings

With the FFmpeg executable available on PATH, or its absolute path set in `JARVIS_SPIKE_FFMPEG`, use the local record command:

```powershell
node_modules/.bin/electron.cmd experiments/visual-spike/host.cjs hud --record
node_modules/.bin/electron.cmd experiments/visual-spike/host.cjs glass --record
```

This deliberately records a bounded Windows desktop region containing the study and a local test workspace. Outputs are `dist/spike-evidence/hud.mp4` and `glass.mp4`. The accompanying sound is the exact deterministic PCM, aligned to the visible start marker at video-frame precision. The recorder does not acquire microphone audio or system loopback. Keep unrelated windows outside the capture region.

The glass shader, membrane geometry, fixture and HUD drawing are original. Neither study distributes upstream shaders, textures, demo footage or fonts. The existing React, Vite and Electron dependencies are sufficient for rendering.
