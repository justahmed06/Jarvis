// AC-E11 teardown attribution (PR #10, after e8cd2c0). Run: npx electron experiments/execution-spike/teardown-probe.cjs [trials]
// Uses the production approvalDialogOptions/showApproval from dist. For each trial it records, with a 1 ms
// setInterval gap timer (no monitorEventLoopDelay), every gap > 15 ms with its offset from show and from abort.
// Conditions:
//   idle      - no dialog, same 1000 ms window (instrumentation-only control)
//   abort     - dialog shown, aborted at 500 ms (what the smoke measures)
//   window    - as abort, with a visible, focused BrowserWindow (the smoke has Jarvis windows open)
// Writes results/teardown-<stamp>.json.
const { app, BrowserWindow, dialog } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { showApproval } = require(path.resolve('dist/desktop-main/execution.cjs'));

const trials = Number(process.argv.at(-1)) || 20;
const request = { id: 'probe', app: 'notepad', label: 'Notepad', kind: 'windows', location: 'C:\\Windows\\System32\\notepad.exe', expiresInSeconds: 30 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function trial(kind) {
  const gaps = [];
  const start = performance.now();
  let abortedAt = null;
  let last = start;
  const timer = setInterval(() => {
    const now = performance.now();
    if (now - last > 15) gaps.push({ ms: Math.round(now - last), fromShow: Math.round(last - start), fromAbort: abortedAt === null ? null : Math.round(last - abortedAt) });
    last = now;
  }, 1);
  if (kind === 'idle') {
    await sleep(1000);
  } else {
    const controller = new AbortController();
    const shown = showApproval(dialog, request, controller.signal);
    await sleep(500);
    abortedAt = performance.now();
    controller.abort();
    await shown;
    const closedMs = performance.now() - abortedAt;
    await sleep(500 - Math.min(500, closedMs));
  }
  clearInterval(timer);
  const max = gaps.reduce((worst, gap) => (gap.ms > worst.ms ? gap : worst), { ms: 0 });
  return { kind, max: max.ms, maxFromShow: max.fromShow ?? null, maxFromAbort: max.fromAbort ?? null, gaps };
}

app.whenReady().then(async () => {
  const results = [];
  for (let i = 0; i < trials; i++) results.push(await trial('idle'), await trial('abort'));
  const window = new BrowserWindow({ width: 600, height: 400, show: true });
  await window.loadURL('data:text/html,<p>Jarvis stand-in</p>');
  window.focus();
  for (let i = 0; i < trials; i++) results.push(await trial('window'));
  window.destroy();
  const summary = {};
  for (const kind of ['idle', 'abort', 'window']) {
    const rows = results.filter(row => row.kind === kind);
    const maxes = rows.map(row => row.max).sort((a, b) => a - b);
    summary[kind] = { trials: rows.length, over50: maxes.filter(ms => ms >= 50).length, median: maxes[Math.floor(maxes.length / 2)], worst: maxes.at(-1),
      worstAtAbort: rows.filter(row => row.maxFromAbort !== null && row.maxFromAbort >= -5 && row.maxFromAbort <= 50).length };
  }
  const out = path.join(__dirname, 'results');
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `teardown-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify({ electron: process.versions.electron, summary, results }, null, 1));
  console.log('teardown summary', JSON.stringify(summary), file);
  app.quit();
});
