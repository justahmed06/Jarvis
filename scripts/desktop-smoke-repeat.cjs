// Controlled local repeatability for the desktop smoke. Test tooling only.
// It changes no assertion, threshold or privacy scan in scripts/desktop-smoke.cjs. For each run it:
//  - gives the Electron process a fresh, empty TEMP/TMP. The smoke's AC7 scan walks tmpdir() and the profile,
//    which are created inside it, so the scan still covers every temporary path the app inherits. Only unrelated
//    files from other programs drop out of the walk,
//  - waits (bounded) for a quiet desktop, measured as whole-machine CPU busy %, and records the value it measured,
//  - keeps the full log and extracts pass/fail, the failing assertion and the smoke's metric lines.
// Usage: node scripts/desktop-smoke-repeat.cjs [runs=5] [quietPercent=20]
const { spawn } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const runs = Number(process.argv[2] ?? 5);
const quietPercent = Number(process.argv[3] ?? 20);
const root = path.join(os.tmpdir(), 'jarvis-smoke-repeat');
const electron = path.resolve('node_modules/electron/dist/electron.exe');
const METRICS = /^(Mode-switch stress|Sustained switch stress|\d+ appearances|Vision paced audio|Vision latency|AC7 |Vision microphone continuity|Vision smoke passed|Microphone accounting|Execution smoke|Shared lifecycle passed|Desktop smoke passed)/;

function cpuTimes() {
  return os.cpus().reduce((sum, cpu) => {
    const t = cpu.times;
    sum.busy += t.user + t.nice + t.sys + t.irq;
    sum.total += t.user + t.nice + t.sys + t.irq + t.idle;
    return sum;
  }, { busy: 0, total: 0 });
}
async function busyPercent(ms = 2000) {
  const a = cpuTimes();
  await new Promise(resolve => setTimeout(resolve, ms));
  const b = cpuTimes();
  return Math.round(((b.busy - a.busy) / (b.total - a.total)) * 100);
}
async function waitQuiet(limitMs = 60_000) {
  const samples = [];
  const end = Date.now() + limitMs;
  do {
    samples.push(await busyPercent());
    if (samples.at(-1) <= quietPercent) return { quiet: true, busy: samples.at(-1), samples };
  } while (Date.now() < end);
  return { quiet: false, busy: samples.at(-1), samples };
}

function runOnce(temp) {
  return new Promise(resolve => {
    const env = { ...process.env, TEMP: temp, TMP: temp };
    delete env.CI; // the CI-only native probe never runs on a personal desktop
    const child = spawn(electron, ['scripts/desktop-smoke.cjs'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; });
    child.stderr.on('data', chunk => { log += chunk; });
    child.on('exit', code => resolve({ code, log }));
  });
}

(async () => {
  const startedAt = new Date().toISOString();
  const results = [];
  for (let i = 1; i <= runs; i++) {
    const quiet = await waitQuiet();
    const temp = path.join(root, `run-${i}`);
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(temp, { recursive: true });
    const started = Date.now();
    const { code, log } = await runOnce(temp);
    const lines = log.split(/\r?\n/);
    // The smoke deliberately logs expected IPC denials ("Error occurred in handler…"); only a failed run has a cause.
    const failure = code === 0 ? undefined : lines.find(line => /^(AssertionError \[|Error: |\S*Error: )/.test(line));
    const detail = failure ? lines.slice(lines.indexOf(failure), lines.indexOf(failure) + 4).filter(line => /actual|expected|^\s*(AssertionError|Error)/.test(line)) : [];
    const metrics = lines.filter(line => METRICS.test(line)).map(line => line.slice(0, 600));
    writeFileSync(path.join(root, `run-${i}.log`), log);
    results.push({ run: i, pass: code === 0, exitCode: code, seconds: Math.round((Date.now() - started) / 1000), cpuBusyBefore: quiet.busy, quietReached: quiet.quiet, failure: detail, metrics });
    console.log(`run ${i}: ${code === 0 ? 'PASS' : 'FAIL'} cpu-before ${quiet.busy}%${quiet.quiet ? '' : ' (quiet not reached)'}${failure ? ' — ' + failure : ''}`);
  }
  const summary = { startedAt, machine: process.env.JARVIS_PROBE_MACHINE ?? 'local', node: process.version, cpus: os.cpus().length, quietPercent, runs: results,
    passed: results.filter(result => result.pass).length };
  const out = path.join(root, 'summary.json');
  writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(`passed ${summary.passed}/${runs}; summary ${out}`);
  process.exitCode = summary.passed === runs ? 0 : 1;
})();
