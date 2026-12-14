// Native verification for Operation Execution (review of bf8b50e). Test tooling only; production never loads it.
// Drives the production ExecutionController with the real Windows launcher and process queries, with approval
// replaced by an automatic "Open" (the native dialog is covered separately by the desktop smoke). It:
//  1. launches each requested app that is NOT already running (it never touches the user's running apps),
//  2. requests it again while the probe's own instance runs (warm, already-running path),
//  3. replays a finished call id (no second launch or response),
//  4. races final executable validation on a real file system: the target is removed during the pre-launch
//     snapshot and must not be launched.
// Cleanup ownership (re-reviews of bf59b01 and ac4f203). The probe owns a process only when it is the child that the
// production launcher spawned for one specific dispatch: spawn is intercepted solely for the synchronous duration of
// that dispatch (no other JavaScript can run in between), and the child's file and arguments must equal the target.
// Owned children are terminated through their own handles, and a termination counts only after the exit event.
// Anything else, including the app process Windows starts when a Store AUMID or the System32 Notepad stub delegates,
// is never terminated: it is left running and counted. The probe never terminates by PID or image name.
// Results hold timings, counts and statuses only.
const childProcess = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const sameFile = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Runs one launcher dispatch, intercepting spawn only while dispatch() runs synchronously. Captured children are
 * owned only when their file and arguments equal the target; others are counted as foreign and never touched.
 */
function captureDispatch(target, dispatch, cp = childProcess) {
  const original = cp.spawn;
  const captured = [];
  cp.spawn = function dispatchSpawn(...args) {
    const child = original.apply(this, args);
    captured.push(child);
    return child;
  };
  let result;
  try {
    result = dispatch();
  } finally {
    cp.spawn = original;
  }
  const owned = captured.filter(child => sameFile(child.spawnfile, target.file)
    && JSON.stringify((child.spawnargs ?? []).slice(1)) === JSON.stringify([...target.args]));
  return { result, owned, foreign: captured.length - owned.length };
}

const hasExited = child => child.exitCode !== null || child.signalCode !== null;

/** Terminates owned children still running; counts a termination only once the process has actually exited. */
async function terminateOwned(children, { timeoutMs = 3000 } = {}) {
  const result = { terminated: 0, alreadyExited: 0, failed: 0 };
  await Promise.all(children.map(async child => {
    if (hasExited(child)) { result.alreadyExited++; return; }
    const exited = new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      child.once('exit', () => { clearTimeout(timer); resolve(true); });
    });
    let requested = false;
    try { requested = child.kill(); } catch { requested = false; }
    if (requested && (await exited || hasExited(child))) result.terminated++;
    else result.failed++;
  }));
  return result;
}

/** New matching processes the probe cannot prove it created. They are reported, never terminated. */
function unownedNew(baseline, after, owned) {
  const ownedPids = new Set(owned.map(child => child.pid));
  return after.filter(sample => !baseline.some(old => old.pid === sample.pid) && !ownedPids.has(sample.pid)).length;
}

// createNativeOps must be the real factory. The desktop smoke replaces the module export with test doubles, so it
// passes the original explicitly; the probe refuses to run on anything but the real launcher.
async function probe({ build = path.resolve('dist'), apps = ['notepad', 'calculator'], createNativeOps } = {}) {
  const execution = require(path.join(build, 'desktop-main/execution.cjs'));
  const launch = require(path.join(build, 'desktop-main/windows-launch.cjs'));
  const create = createNativeOps ?? launch.createNativeOps;
  const real = create();
  const notepad = await real.resolve(launch.catalogEntry('notepad'));
  const system32 = path.win32.join(process.env.SystemRoot ?? '', 'System32').toLowerCase() + '\\';
  if (!notepad || !notepad.file.toLowerCase().startsWith(system32)) throw new Error('the native probe needs the real launcher');
  const results = { elevation: await real.elevation(), apps: [], race: null };
  if (results.elevation === 'unknown') throw new Error('whoami mandatory label was not parsed');

  const controller = (ops, responses) => new execution.ExecutionController({
    ops, enabled: () => 'enabled', liveSession: () => 1, visible: () => true, locked: () => false, userSpoke: () => true,
    confirm: async () => true, respond: (_session, id, response) => responses.push({ id, response, at: performance.now() }), changed() {},
  });
  const waitFor = async (check, label, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('Timed out: ' + label);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };

  for (const id of apps) {
    const entry = launch.catalogEntry(id);
    const baseline = await real.observe(entry.image, { windows: false });
    if (!baseline) throw new Error('tasklist failed for ' + id);
    if (baseline.length) { results.apps.push({ app: id, skipped: 'already running before the probe' }); continue; }
    const responses = [];
    let spawns = 0;
    const owned = [];
    let foreign = 0;
    const ops = { ...real, spawn: target => {
      spawns++;
      const captured = captureDispatch(target, () => real.spawn(target));
      owned.push(...captured.owned);
      foreign += captured.foreign;
      return captured.result;
    } };
    const control = controller(ops, responses);
    const ask = async callId => {
      const started = performance.now();
      control.handleCalls(1, [{ id: callId, name: 'open_application', args: { app: id } }]);
      await waitFor(() => responses.some(entry => entry.id === callId), id + ' ' + callId);
      const { response, at } = responses.find(entry => entry.id === callId);
      return { status: response.status, process: response.process, window: response.window, ms: Math.round(at - started) };
    };
    const record = { app: id };
    try {
      record.cold = await ask('cold');
      record.warm = await ask('warm');
      control.handleCalls(1, [{ id: 'cold', name: 'open_application', args: { app: id } }]);
      await new Promise(resolve => setTimeout(resolve, 500));
      record.replay = { spawns, responses: responses.length };
      if (spawns !== 2 || responses.length !== 2) throw new Error(`${id}: a replayed call id launched or answered again`);
    } finally {
      const after = (await real.observe(entry.image, { windows: false })) ?? [];
      // Report, never terminate, matching processes the probe cannot prove it created.
      record.cleanup = { owned: owned.length, foreign, ...(await terminateOwned(owned)), leftRunning: unownedNew(baseline, after, owned) };
    }
    if (record.cleanup.failed) throw new Error(`${id}: ${record.cleanup.failed} probe-owned process(es) did not exit after termination`);
    results.apps.push(record);
  }

  // Executable validation race on a real file system. LOCALAPPDATA points at a temporary folder holding a copy of
  // whoami.exe named Code.exe (harmless if it ever ran). Program Files is pointed at an empty folder so only the
  // temporary candidate exists. The file is moved away during the pre-launch snapshot.
  // The launcher refuses any path whose real path differs (links, junctions, 8.3 short names such as the hosted
  // runner's RUNNER~1 temp folder), so the fixture lives at its long real path.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'jarvis-execution-race-')));
  try {
    const empty = path.join(root, 'empty');
    const local = path.join(root, 'local');
    const folder = path.join(local, 'Programs', 'Microsoft VS Code');
    mkdirSync(empty);
    mkdirSync(folder, { recursive: true });
    const exe = path.join(folder, 'Code.exe');
    copyFileSync(path.join(process.env.SystemRoot, 'System32', 'whoami.exe'), exe);
    const raceOps = create({ ...process.env, LOCALAPPDATA: local, ProgramFiles: empty, 'ProgramFiles(x86)': empty, ProgramW6432: empty });
    let spawned = 0;
    let snapshots = 0;
    const ops = {
      ...raceOps,
      spawn: target => { spawned++; return raceOps.spawn(target); },
      observe: async (image, options) => {
        const sample = await raceOps.observe(image, options);
        if (snapshots++ === 0) renameSync(exe, exe + '.moved'); // removed after approval, during the snapshot
        return sample;
      },
    };
    const target = await raceOps.resolve(launch.catalogEntry('vscode'));
    if (!target || target.file.toLowerCase() !== exe.toLowerCase()) {
      const { lstatSync } = require('node:fs');
      let real = null;
      try { real = realpathSync.native(exe); } catch (error) { real = String(error.code); }
      throw new Error('race fixture did not resolve to the temporary executable: ' + JSON.stringify({
        exe, real, file: lstatSync(exe).isFile(), resolved: target?.file ?? null,
        root: launch.rootOf({ LOCALAPPDATA: local }, 'LOCALAPPDATA'),
      }));
    }
    const responses = [];
    controller(ops, responses).handleCalls(1, [{ id: 'race', name: 'open_application', args: { app: 'vscode' } }]);
    await waitFor(() => responses.length === 1, 'race response');
    results.race = { status: responses[0].response.status, launch: responses[0].response.launch, spawned };
    if (spawned !== 0 || responses[0].response.status !== 'unavailable') throw new Error('an executable removed during the snapshot was launched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return results;
}

module.exports = { probe, captureDispatch, terminateOwned, unownedNew };
if (require.main === module) {
  probe({ apps: process.argv.slice(2).length ? process.argv.slice(2) : undefined })
    .then(result => { console.log('Execution native probe', JSON.stringify(result)); })
    .catch(error => { console.error(error); process.exitCode = 1; });
}
