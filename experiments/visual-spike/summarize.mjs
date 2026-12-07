import fs from 'node:fs';
const source = process.argv[2] || 'dist/spike-evidence/benchmark.ndjson';
const rows = fs.readFileSync(source, 'utf8').trim().split(/\r?\n/).map(row => JSON.parse(row));
const median = values => {
  const valid = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  return valid.length ? valid[Math.floor(valid.length / 2)].toFixed(1) : 'unavailable';
};
console.log('| Renderer | Size | State | Runs | FPS | p50 / p95 / p99 ms | > budget frames | CPU % of core | GPU % | Working set MiB |');
console.log('|---|---|---|---:|---:|---|---:|---:|---:|---:|');
for (const variant of ['baseline', 'hud', 'glass']) {
  for (const mode of ['full', 'compact']) {
    for (const state of ['idle', 'speaking']) {
      const trials = new Map();
      for (const row of rows) {
        if (row.variant === variant && row.mode === mode && row.state === state && row.seconds === 60) trials.set(row.round, row);
      }
      const group = [...trials.values()];
      const val = key => median(group.map(row => row[key]));
      const memory = median(group.map(row => Object.values(row.workingSetMiB).reduce((a, b) => a + b, 0)));
      console.log('| ' + [variant, mode, state, group.length, val('fps'), [val('p50'), val('p95'), val('p99')].join(' / '), val('longFrames'), val('cpuOneCore'), val('gpuPercent'), memory].join(' | ') + ' |');
    }
  }
}
