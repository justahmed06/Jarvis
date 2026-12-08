const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow } = require('electron');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = path.resolve(__dirname, '../../dist/spike-evidence');
fs.mkdirSync(results, { recursive: true });

function gpuSampler(pid) {
  const script = path.join(__dirname, 'gpu.ps1');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, String(pid)], { windowsHide: true });
  let pending = '', samples = [];
  child.stdout.on('data', data => {
    pending += data;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) if (line.trim() && Number.isFinite(Number(line))) samples.push({ at: Date.now(), value: Number(line) });
  });
  return { values: (start, end) => samples.filter(x => x.at >= start && x.at <= end).map(x => x.value), stop: () => child.kill() };
}
exports.gpuSampler = gpuSampler;
const mean = a => a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(2) : null;
const quantile = (a, q) => a.length ? +a[Math.ceil(a.length * q) - 1].toFixed(2) : null;
async function measure({ variant, wc, shell }, js) {
  const round = Number(process.env.JARVIS_SPIKE_RUN || 1);
  const seconds = Number(process.env.JARVIS_SPIKE_SECONDS || 60);
  assert.ok(Number.isInteger(seconds) && seconds > 0);
  const gpu = app.getAppMetrics().find(p => p.type === 'GPU');
  const counter = gpu && gpuSampler(gpu.pid);
  try {
    for (const mode of ['full', 'compact']) {
      if (mode === 'compact') await js("study.action('float')");
      for (const state of ['idle', 'speaking']) {
        await js(state === 'idle' ? "study.setState('idle')" : "study.play()");
        await sleep(10000);
        const before = app.getAppMetrics();
        const begin = Date.now();
        await js('study.engine.measure(true)');
        const memory = {};
        for (let second = 0; second < seconds; second++) {
          await sleep(1000);
          for (const proc of app.getAppMetrics()) {
            const name = proc.type + ' ' + proc.pid;
            (memory[name] ??= []).push(proc.memory.workingSetSize / 1024);
          }
        }
        const { intervals, ...visual } = await js('study.engine.stats()');
        const end = Date.now(), after = app.getAppMetrics();
        await js('study.engine.measure(false)');
        intervals.sort((a, b) => a - b);
        const row = {
          variant, round, mode, state, seconds, elapsed: (end - begin) / 1000, ...visual, draws: intervals.length,
          fps: +(intervals.length * 1000 / (end - begin)).toFixed(2), p50: quantile(intervals, .5), p95: quantile(intervals, .95), p99: quantile(intervals, .99),
          longFrames: intervals.filter(x => x > (state === 'idle' ? 150 : 50)).length,
          cpuOneCore: +(after.reduce((sum, p) => {
            const last = before.find(x => x.pid === p.pid);
            return sum + (last ? p.cpu.cumulativeCPUUsage - last.cpu.cumulativeCPUUsage : 0);
          }, 0) * 100000 / (end - begin)).toFixed(2),
          workingSetMiB: Object.fromEntries(Object.entries(memory).map(([k, v]) => [k, mean(v)])),
          gpuPercent: mean(counter?.values(begin, end) || []), gpuSamples: counter?.values(begin, end).length || 0,
          refreshHz: require('electron').screen.getDisplayMatching(shell.getBounds()).displayFrequency
        };
        const report = process.env.JARVIS_SPIKE_REPORT || path.join(results, 'benchmark.ndjson');
        fs.appendFileSync(report, JSON.stringify(row) + '\n');
        console.log(JSON.stringify(row));
      }
    }
  } finally { counter?.stop(); }
}
async function verify({ variant, wc, shell, mini, presenter }, js) {
  const pid = wc.getOSProcessId();
  const stats = () => js('study.engine.stats()');
  assert.equal(await js('study.position()'), 0);
  assert.equal(await js('document.querySelector("#state").value'), 'idle');
  await js('study.play()');
  console.log('Fixture running');
  const before = await stats();
  await sleep(400);
  assert.ok((await stats()).frames > before.frames);
  for (let n = 0; n < 20; n++) {
    await js("study.action('float')");
    assert.equal(mini.contentView.children[0].webContents, wc);
    await js("study.action('restore')");
    assert.equal(shell.contentView.children[0].webContents, wc);
  }
  assert.equal(wc.getOSProcessId(), pid);
  console.log('20 round trips complete');
  const workspace = new BrowserWindow({
    width: 300, height: 150, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  try {
    await workspace.loadURL('about:blank');
    workspace.show();
    workspace.focus();
    await sleep(200);
    assert.ok(workspace.isFocused(), 'test workspace has foreground focus');
    await js("study.action('float')");
    await sleep(250);
    assert.ok(workspace.isFocused(), 'floating companion preserves foreground focus');
    await js("study.action('expand')");
    assert.equal(await js("document.body.classList.contains('expanded')"), true);
    await js("study.action('pin')");
    assert.ok(presenter.pinned);
    const deadline = Date.now() + 2000;
    while (!mini.isAlwaysOnTop() && Date.now() < deadline) await sleep(50);
    assert.ok(mini.isAlwaysOnTop());
  } finally { workspace.destroy(); }
  await js("study.action('restore')");
  if (variant === 'glass') shell.minimize();
  else shell.hide();
  await sleep(400);
  assert.equal(await js('study.visible()'), false);
  console.log('Native window hidden or minimized');
  const hidden = await stats();
  const elapsed = await js('study.elapsed()');
  await sleep(30000);
  assert.equal(await js('study.visible()'), false);
  assert.equal((await stats()).frames, hidden.frames);
  assert.ok(await js('study.elapsed()') - elapsed > 29);
  if (shell.isMinimized()) shell.restore();
  else shell.show();
  await sleep(500);
  assert.ok((await stats()).frames > hidden.frames, 'draws resume when shown');
  await js("document.querySelector('#motion').value='reduced'; document.querySelector('#motion').onchange()");
  const still = await stats();
  await sleep(700);
  assert.equal((await stats()).frames, still.frames);
  await js("study.setState('processing')");
  const changed = await stats();
  assert.ok(changed.frames > still.frames, 'accessible still pose updates with state');
  await sleep(250);
  assert.equal((await stats()).frames, changed.frames);
  if (variant === 'glass') {
    assert.equal(still.backend, 'WebGL');
    await js('study.engine.loseContext()');
    await sleep(200);
    assert.equal((await stats()).backend, 'Canvas 2D');
    // Fail initial context creation as well as a running context.
    await js(`const original=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl'?null:original.call(this,type,...args)};
      study.engine.resetQuality();
      HTMLCanvasElement.prototype.getContext=original;undefined;`);
    assert.equal((await stats()).backend, 'Canvas 2D');
  }
  await js("document.querySelector('#interrupt').click()");
  assert.equal(await js('study.position()'), 0);
  console.log(variant + ' verified: 20 native round trips; one renderer; 0 hidden draws in 30 s; fixture clock advanced; reduced motion static; interrupt resets playhead.');
}
exports.run = async host => {
  const js = code => host.wc.executeJavaScript(code, true);
  if (host.mode === '--measure') await measure(host, js);
  if (host.mode === '--verify') await verify(host, js);
  if (host.mode === '--record') await require('./record.cjs').record(host, js, results);
};
