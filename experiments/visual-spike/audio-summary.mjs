import fs from 'node:fs';

const trials = process.argv.slice(2).flatMap(file => fs.readFileSync(file, 'utf8').split(/\r?\n/)
  .filter(line => line.startsWith('AUDIO_COMPARISON '))
  .map(line => JSON.parse(line.slice('AUDIO_COMPARISON '.length))));

if (!trials.length) throw new Error('Pass the smoke logs for baseline, hud and glass');
const samples = new Map();
for (const { study, counters, trace } of trials) {
  const dropped = name => trace.phases.find(phase => phase.name === name).dropped;
  const steady = dropped('steady-end') - dropped('steady-start');
  const stall = dropped('stall-end') - dropped('stall-start');
  const moves = dropped('round-trips-end') - dropped('round-trips-start');
  const other = trace.dropped - steady - stall - moves;
  const totalWithoutStall = trace.dropped - stall;
  if (!samples.has(study)) samples.set(study, []);
  samples.get(study).push(totalWithoutStall);
  console.log(JSON.stringify({ study, steady, stall, moves, other, totalWithoutStall,
    maxAckMs: Math.round(trace.maxAckMs), playbackDrops: counters['Dropped playback / mic'].split(' / ')[0] }));
}
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
const baseline = samples.get('baseline');
if (!baseline || !samples.has('hud') || !samples.has('glass')) throw new Error('Incomplete audio comparison');
for (const candidate of ['hud','glass']) {
  const values = samples.get(candidate);
  if (values.length !== baseline.length) throw new Error('Unmatched trial counts');
  if (median(values) > median(baseline)) {
    console.error(candidate + ' had more non-stall capture loss than baseline');
    process.exitCode = 1;
  }
}
