const { app, BrowserWindow, powerSaveBlocker, screen } = require('electron');
const { appendFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { gpuSampler } = require('../experiments/visual-spike/evidence.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const mean = values => values.length ? +(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2) : null;
const percentile = (sorted, q) => sorted.length ? +sorted[Math.ceil(sorted.length * q) - 1].toFixed(2) : null;

exports.measure = async ({ contents, fixture, selectAppearance, until, findHost }) => {
  const seconds = Number(process.env.JARVIS_APPEARANCE_BENCHMARK);
  const round = Number(process.env.JARVIS_APPEARANCE_ROUND ?? 1);
  assert.ok(Number.isInteger(seconds) && seconds >= 5 && seconds <= 20);
  assert.ok(Number.isInteger(round) && round >= 1 && round <= 3);
  const out = path.resolve('dist/appearance-evidence');
  mkdirSync(out, {recursive: true});
  const blocker = powerSaveBlocker.start('prevent-display-sleep');
  const js = code => contents.executeJavaScript(code, true);
  const gpu = app.getAppMetrics().find(process => process.type === 'GPU');
  const counter = gpu && gpuSampler(gpu.pid);
  let feed;
  try {
    await js(`window.drawTimes = undefined;
      function recordDraw(canvas) {
        if (window.drawTimes && canvas.closest('.orb')) window.drawTimes.push(performance.now());
      }
      for (const [prototype, method] of [[CanvasRenderingContext2D.prototype, 'clearRect'], [WebGLRenderingContext.prototype, 'drawArrays']]) {
        const draw = prototype[method];
        prototype[method] = function(...args) { recordDraw(this.canvas); return draw.apply(this,args); };
      }
      // Keep the test's native window visibility in the cockpit snapshot.
      // On an occluded Windows test desktop Chromium can independently
      // report its document hidden even when the test window is visible.
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
      undefined;`);
    const styles = await js("[...document.querySelector('.appearance-control select').options].map(option => option.value)");
    const select = async name => {
      await selectAppearance(contents, name);
      await until(() => js(`document.querySelector('.orb')?.dataset.appearance === '${name}'`), 'appearance applied');
    };
    await select('stark');
    const switchMode = async (mode) => {
      await js(`jarvisDesktop.setPresentation('${mode}')`);
      await until(async () => (await js('jarvisDesktop.getCockpit()')).mode === mode, 'native presentation applied');
    };
    const click = name => js(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === '${name}').click()`);
    const sample = Buffer.alloc(4800);
    for (let i = 0; i < 2400; i++) {
      const t = i / 24000;
      sample.writeInt16LE(Math.round(2200 * Math.sin(2 * Math.PI * 160 * t) * Math.sin(Math.PI * i / 2400) ** 2), i * 2);
    }
    const part = { inlineData: { mimeType: 'audio/pcm;rate=24000', data: sample.toString('base64') } };
    const submit = count => fixture.receive({serverContent: {modelTurn: {parts: Array(count).fill(part)}}});
    for (const speaking of [false, true]) {
      if (speaking) {
        await switchMode('command');
        await click('Start voice');
        await until(() => fixture.micPackets > 0, 'synthetic microphone started');
        // Keep a fixed lead against the monotonic clock even if Windows timer
        // callbacks slip. Otherwise the fixture itself slowly starves playback.
        const started = performance.now();
        let submitted = 0;
        const maintainLead = () => {
          const target = Math.floor((performance.now() - started + 2200) / 100);
          if (target > submitted) {
            submit(target - submitted);
            submitted = target;
          }
        };
        maintainLead();
        feed = setInterval(maintainLead, 250);
      }
      for (const mode of ['command', 'companion']) {
        await switchMode(mode);
        const cases = styles.map((_, index) => ({ appearance: styles[(index + round - 1) % styles.length], panel: false }));
        if (process.env.JARVIS_BENCHMARK_PANEL === '1') cases.push({ appearance: 'aura', panel: true });
        for (const { appearance, panel } of cases) {
          if (mode === 'companion') await js('jarvisDesktop.setCompanionExpanded(true)');
          await select(appearance);
          if (mode === 'companion') await js('jarvisDesktop.setCompanionExpanded(false)');
          if (panel) await js('jarvisDesktop.openSettings()');
          const host = findHost(mode === 'command' ? 'Jarvis Command Center' : 'Jarvis Companion');
          if (process.env.JARVIS_BENCHMARK_FOREGROUND === '1') host.setAlwaysOnTop(true, 'screen-saver');
          if (host.isMinimized()) host.restore();
          if (!host.isVisible()) host.showInactive();
          host.moveTop();
          await sleep(3000);
          try {
            await until(() => js(`
              document.querySelector('.orb').dataset.state === '${speaking ? 'speaking' : 'idle'}' &&
              document.querySelector('.orb canvas').dataset.animate === 'true'
            `), 'expected visual voice state');
          } catch (error) {
            console.error('BENCHMARK_STATE', JSON.stringify(await js(`(async () => ({
              state: document.querySelector('.orb').dataset.state,
              motion: document.querySelector('.orb canvas').dataset.motion, hidden: document.hidden,
              snapshot: await jarvisDesktop.getCockpit()
            }))()`)));
            throw error;
          }
          const before = app.getAppMetrics();
          const begin = Date.now();
          const memory = [];
          await js('window.drawTimes = []; undefined');
          for (let s = 0; s < seconds; s++) {
            await sleep(1000);
            memory.push(app.getAppMetrics().reduce((sum, entry) => sum + entry.memory.workingSetSize / 1024, 0));
          }
          const drawTimes = await js('(() => { const samples = window.drawTimes; window.drawTimes = undefined; return samples; })()');
          const end = Date.now();
          const after = app.getAppMetrics();
          const intervals = drawTimes.slice(1).map((time, index) => time - drawTimes[index]).sort((a, b) => a - b);
          const cpu = after.reduce((sum, current) => {
            const previous = before.find(start => start.pid === current.pid);
            return sum + (previous ? current.cpu.cumulativeCPUUsage - previous.cpu.cumulativeCPUUsage : 0);
          }, 0);
          const row = { round, appearance, mode, speaking, panel, seconds,
            controlledVisibility: process.env.JARVIS_BENCHMARK_CONTROL_VISIBILITY === '1',
            fps: +(drawTimes.length * 1000 / (end - begin)).toFixed(2),
            p50: percentile(intervals, .5), p95: percentile(intervals, .95), p99: percentile(intervals, .99),
            cpuOneCore: +(cpu * 100000 / (end - begin)).toFixed(2),
            gpuPercent: mean(counter?.values(begin, end) ?? []),
            memoryMiB: mean(memory), backend: await js("document.querySelector('.orb canvas').dataset.backend"),
            qualityTier: await js("Number(document.querySelector('.orb canvas').dataset.qualityTier)"),
            refreshHz: screen.getPrimaryDisplay().displayFrequency };
          appendFileSync(path.join(out, process.env.JARVIS_APPEARANCE_REPORT ?? 'benchmark.ndjson'), JSON.stringify(row) + '\n');
          console.log('APPEARANCE_METRICS', JSON.stringify(row));
          if (panel) BrowserWindow.getAllWindows().find(window => window.getTitle() === 'Jarvis Control Panel')?.close();
        }
      }
    }
    await switchMode('command');
    const audio = await js(`Object.fromEntries(
      [...document.querySelectorAll('.diagnostics dt')].map(dt => [dt.textContent,dt.nextElementSibling.textContent]))`);
    const audioReport = (process.env.JARVIS_APPEARANCE_REPORT ?? 'benchmark.ndjson').replace(/\.ndjson$/, '') + '-audio.ndjson';
    appendFileSync(path.join(out, audioReport), JSON.stringify({ round, ...audio }) + '\n');
    console.log('BENCHMARK_AUDIO', JSON.stringify(audio));
    assert.equal(fixture.connects, 1);
    clearInterval(feed);
    await click('Stop');
    await until(async () => !(await js('jarvisDesktop.getCockpit()')).micReady, 'fixture capture released');
  } finally {
    clearInterval(feed);
    counter?.stop();
    powerSaveBlocker.stop(blocker);
  }
};
