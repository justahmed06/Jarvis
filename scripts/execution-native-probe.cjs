// Native verification for Operation Execution (review of bf8b50e). Test tooling only; production never loads it.
// Drives the production ExecutionController with the real Windows launcher and process queries, with approval
// replaced by an automatic "Open" (the native dialog is covered separately by the desktop smoke). It:
//  1. launches each requested app that is NOT already running (it never touches the user's running apps),
//  2. requests it again while the probe's own instance runs (warm, already-running path),
//  3. replays a finished call id (no second launch or response),
//  4. races final executable validation on a real file system: the target is removed during the pre-launch
//     snapshot and must not be launched.
// Cleanup (re-review of bf59b01): the probe terminates only ChildProcess objects that the production launcher spawned
// while the probe ran, through their own process handle, and only while they are still running. It never terminates
// by PID or image name, because a user can start the same application during the probe. Processes Windows starts on
// the launcher's behalf (for example the Store Notepad or Calculator behind the System32 stubs) cannot be proven to
// be the probe's, so they are left running and counted. Results hold timings, counts and statuses only.
const childProcess = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

/** Records every ChildProcess spawned through node:child_process until restore(). It changes no behaviour. */
function recordLaunches() {
  const original = childProcess.spawn;
  const children = [];
  childProcess.spawn = function recordingSpawn(...args) {
    const child = original.apply(this, args);
    children.push(child);
    return child;
  };
  return { children, restore: () => { childProcess.spawn = original; } };
}

/** Terminates only the given probe-spawned children that are still running, through their own handles. */
function cleanupOwned(children) {
  const result = { killed: 0, exited: 0 };
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null && !child.killed) {
      child.kill();
      result.killed++;
    } else {
      result.exited++;
    }
  }
  return result;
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
    const ops = { ...real, spawn: target => { spawns++; return real.spawn(target); } };
    const control = controller(ops, responses);
    const ask = async callId => {
      const started = performance.now();
      control.handleCalls(1, [{ id: callId, name: 'open_application', args: { app: id } }]);
      await waitFor(() => responses.some(entry => entry.id === callId), id + ' ' + callId);
      const { response, at } = responses.find(entry => entry.id === callId);
      return { status: response.status, process: response.process, window: response.window, ms: Math.round(at - started) };
    };
    const record = { app: id };
    const recorder = recordLaunches();
    try {
      record.cold = await ask('cold');
      record.warm = await ask('warm');
      control.handleCalls(1, [{ id: 'cold', name: 'open_application', args: { app: id } }]);
      await new Promise(resolve => setTimeout(resolve, 500));
      record.replay = { spawns, responses: responses.length };
      if (spawns !== 2 || responses.length !== 2) throw new Error(`${id}: a replayed call id launched or answered again`);
    } finally {
      recorder.restore();
      record.cleanup = cleanupOwned(recorder.children);
      // Report, never terminate, matching processes the probe cannot prove it created.
      const owned = new Set(recorder.children.map(child => child.pid));
      const after = (await real.observe(entry.image, { windows: false })) ?? [];
      record.cleanup.leftRunning = after.filter(sample => !baseline.some(old => old.pid === sample.pid) && !owned.has(sample.pid)).length;
    }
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

module.exports = { probe, recordLaunches, cleanupOwned };
if (require.main === module) {
  probe({ apps: process.argv.slice(2).length ? process.argv.slice(2) : undefined })
    .then(result => { console.log('Execution native probe', JSON.stringify(result)); })
    .catch(error => { console.error(error); process.exitCode = 1; });
}
