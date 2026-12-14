// Operation Execution gate G-E2 (dialog part). Run: npx electron experiments/execution-spike/dialog-probe.cjs
// Opens the planned approval dialog parented to a BaseWindow (as Command Center and Companion are), aborts it with an
// AbortSignal, and measures main-thread event-loop delay while it is open. Writes timings only.
const { app, BaseWindow, dialog } = require('electron');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const options = (signal, label) => ({
  type: 'question', title: 'Jarvis: approve action', message: `Open ${label}?`,
  detail: 'Gemini asked to open this application during your voice conversation.\nNothing else will run. This request expires in 30 seconds.',
  buttons: ["Don't open", `Open ${label}`], defaultId: 0, cancelId: 0, noLink: true, signal,
});

process.on("uncaughtException", e => { require("fs").writeFileSync(path.join(os.tmpdir(), "jarvis-execution-spike", "dialog-error.txt"), String(e && e.stack)); app.exit(2); });
process.on("unhandledRejection", e => { require("fs").writeFileSync(path.join(os.tmpdir(), "jarvis-execution-spike", "dialog-error.txt"), String(e && e.stack)); app.exit(3); });
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const results = {};
  for (const [name, init] of [['command', { width: 960, height: 680 }], ['companion', { width: 224, height: 88, frame: false, resizable: false }]]) {
    const window = new BaseWindow({ ...init, show: true, title: `Probe ${name}` });
    await new Promise(r => setTimeout(r, 400));
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const controller = new AbortController();
    const opened = performance.now();
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 20);
    const answer = dialog.showMessageBox(window, options(controller.signal, 'Notepad'));
    await new Promise(r => setTimeout(r, 1500));
    const abortAt = performance.now();
    controller.abort();
    const result = await answer;
    const closedMs = Math.round(performance.now() - abortAt);
    clearInterval(ticker);
    delay.disable();
    results[name] = { response: result.response, closedAfterAbortMs: closedMs, openMs: Math.round(abortAt - opened), ticksWhileOpen: ticks,
      eventLoopP99Ms: Math.round(delay.percentile(99) / 1e6), eventLoopMaxMs: Math.round(delay.max / 1e6) };
    window.destroy();
  }
  // An already-aborted signal must never show a dialog that could be approved.
  const pre = new AbortController();
  pre.abort();
  const t = performance.now();
  const early = await dialog.showMessageBox(options(pre.signal, 'Calculator'));
  results.preAborted = { response: early.response, ms: Math.round(performance.now() - t) };
  const out = path.join(os.tmpdir(), 'jarvis-execution-spike');
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'g-e2-dialog.json'), JSON.stringify({ electron: process.versions.electron, results }, null, 2));
  console.log(JSON.stringify(results));
  app.quit();
});
