// Operation Execution gate G-E2: native launch and evidence for the eight allowlisted applications.
// Run: node experiments/execution-spike/launch-probe.mjs [--only=notepad,paint] [--out=<dir>]
// Launches each application through the planned mechanism (fixed exe with no arguments, or explorer.exe with one fixed
// shell:AppsFolder AUMID), observes tasklist before and after, and records which evidence appears and when. Window titles
// are reduced to a boolean and never written. Processes this probe newly started are terminated afterwards, except
// browsers and Settings, which may hand off to a process the user already had.
import { spawn, execFile } from 'node:child_process';
import { lstatSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = path.resolve(arg('out') ?? path.join(tmpdir(), 'jarvis-execution-spike'));
const only = arg('only')?.split(',');
const root = key => process.env[key];
const sys = root('SystemRoot');
const APPS = [
  { id: 'notepad', exe: [['SystemRoot', 'System32\\notepad.exe']], image: 'Notepad.exe', cleanup: true },
  { id: 'calculator', exe: [['SystemRoot', 'System32\\calc.exe']], image: 'CalculatorApp.exe', cleanup: true },
  { id: 'paint', aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App', image: 'mspaint.exe', cleanup: true },
  { id: 'snipping_tool', aumid: 'Microsoft.ScreenSketch_8wekyb3d8bbwe!App', image: 'SnippingTool.exe', cleanup: true },
  { id: 'settings', aumid: 'windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel', image: 'SystemSettings.exe', cleanup: false },
  { id: 'edge', exe: [['ProgramFiles(x86)', 'Microsoft\\Edge\\Application\\msedge.exe'], ['ProgramFiles', 'Microsoft\\Edge\\Application\\msedge.exe']], image: 'msedge.exe', cleanup: false, once: true },
  { id: 'chrome', exe: [['ProgramFiles', 'Google\\Chrome\\Application\\chrome.exe'], ['ProgramFiles(x86)', 'Google\\Chrome\\Application\\chrome.exe'], ['LOCALAPPDATA', 'Google\\Chrome\\Application\\chrome.exe']], image: 'chrome.exe', cleanup: false, once: true },
  { id: 'vscode', exe: [['LOCALAPPDATA', 'Programs\\Microsoft VS Code\\Code.exe'], ['ProgramFiles', 'Microsoft VS Code\\Code.exe']], image: 'Code.exe', cleanup: true },
];
const ENV_KEYS = ['SystemRoot', 'SystemDrive', 'windir', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'USERDOMAIN',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'PUBLIC', 'ALLUSERSPROFILE', 'COMPUTERNAME', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'SESSIONNAME', 'LOGONSERVER', 'OneDrive'];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ENV_KEYS.some(k => k.toLowerCase() === key.toLowerCase())));

function resolve(app) {
  for (const [key, rel] of app.exe) {
    const base = root(key);
    if (!base || !/^[A-Za-z]:\\/.test(base)) continue;
    const full = path.resolve(base, rel);
    try { const s = lstatSync(full); if (s.isFile() && !s.isSymbolicLink() && realpathSync.native(full).toLowerCase() === full.toLowerCase()) return full; } catch { /* next */ }
  }
  return null;
}
function observe(image) {
  const started = performance.now();
  return new Promise(done => execFile(path.join(sys, 'System32', 'tasklist.exe'), ['/V', '/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`],
    { windowsHide: true, timeout: 3000, env }, (error, stdout) => {
      const rows = error ? [] : stdout.split(/\r?\n/).filter(line => line.startsWith('"')).map(line => line.slice(1, -1).split('","'));
      done({ ms: Math.round(performance.now() - started), error: !!error,
        processes: rows.filter(r => r[0].toLowerCase() === image.toLowerCase()).map(r => ({ pid: Number(r[1]), window: r[r.length - 1] !== 'N/A' })) });
    }));
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const POLLS = [300, 700, 1200, 2000, 3000, 4500, 6000, 8000];

async function launchOnce(app, label) {
  const before = await observe(app.image);
  const known = new Set(before.processes.map(p => p.pid));
  const file = app.aumid ? path.join(sys, 'explorer.exe') : resolve(app);
  const args = app.aumid ? [`shell:AppsFolder\\${app.aumid}`] : [];
  if (!file) return { app: app.id, label, unavailable: true };
  const t0 = performance.now();
  const launch = await new Promise(done => {
    const child = spawn(file, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: false, env, cwd: path.dirname(file) });
    child.once('spawn', () => { done({ accepted: true, ms: Math.round(performance.now() - t0), childPid: child.pid }); child.unref(); });
    child.once('error', error => done({ accepted: false, code: error.code }));
  });
  const polls = [];
  let firstNew, firstWindow;
  for (const at of POLLS) {
    await wait(Math.max(0, at - (performance.now() - t0)));
    const seen = await observe(app.image);
    const fresh = seen.processes.filter(p => !known.has(p.pid));
    const elapsed = Math.round(performance.now() - t0);
    polls.push({ at: elapsed, tasklistMs: seen.ms, newPids: fresh.length, newWithWindow: fresh.filter(p => p.window).length, total: seen.processes.length, titled: seen.processes.filter(p => p.window).length });
    if (fresh.length && firstNew === undefined) firstNew = elapsed;
    if (fresh.some(p => p.window) && firstWindow === undefined) { firstWindow = elapsed; break; }
  }
  const final = await observe(app.image);
  const survivors = final.processes.filter(p => !known.has(p.pid));
  if (app.cleanup) for (const p of survivors) { try { process.kill(p.pid); } catch { /* exited */ } }
  return { app: app.id, label, mechanism: app.aumid ? 'aumid' : 'exe', launch, before: { processes: before.processes.length, titled: before.processes.filter(p => p.window).length, tasklistMs: before.ms },
    firstNewMs: firstNew, firstWindowMs: firstWindow, finalNewAlive: survivors.length, finalNewWithWindow: survivors.filter(p => p.window).length, polls, cleaned: app.cleanup ? survivors.length : 0 };
}

const results = [];
for (const app of APPS) {
  if (only && !only.includes(app.id)) continue;
  for (const label of app.once ? ['warm'] : ['cold', 'warm']) {
    const result = await launchOnce(app, label);
    results.push(result);
    console.log(JSON.stringify({ app: result.app, label, accepted: result.launch?.accepted, before: result.before, firstNewMs: result.firstNewMs, firstWindowMs: result.firstWindowMs, finalNewAlive: result.finalNewAlive }));
    await wait(1500);
  }
}
mkdirSync(out, { recursive: true });
const report = path.join(out, 'g-e2-launch.json');
writeFileSync(report, JSON.stringify({ machine: process.env.JARVIS_PROBE_MACHINE ?? 'unlabelled', node: process.version, results }, null, 2));
console.log('report', report);
