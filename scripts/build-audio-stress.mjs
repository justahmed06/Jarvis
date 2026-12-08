import path from 'node:path';
import { build } from 'vite';

const project = path.resolve(process.argv[2] ?? '.');
const root = path.join(project, 'src/desktop/renderer');
const calls = {
  'playback-queue.ts': [
    ['const samples = pcm.byteLength / 2;', 'enqueue', 'now, this.tail, this.pending.length, pcm.byteLength'],
    ['const start = this.tail !== undefined', 'ready', 'now, this.tail, chunk.enqueuedAt, this.pending.length, lookahead'],
  ],
  'audio.ts': [
    ['if (this.pumpTimer === undefined) return;', 'prepare', 'this.playback.currentTime'],
    ['this.pumpTimer = undefined;', 'pump', 'this.playback.currentTime'],
    ['if (delay !== undefined) this.pumpTimer', 'timer', 'this.playback.currentTime, delay'],
    ['source.start(start);', 'start', 'this.playback.currentTime, start, buffer.duration'],
  ],
};

const instrument = {
  name: 'jarvis-audio-stress',
  enforce: 'pre',
  transform(source, id) {
    if (path.dirname(path.normalize(id)) !== root) return;
    const insertions = calls[path.basename(id)];
    if (!insertions) return;
    for (const [needle, event, args] of insertions) {
      const position = source.indexOf(needle);
      if (position < 0) throw new Error('Audio stress instrumentation anchor missing: ' + event);
      source = source.slice(0, position) +
        `(globalThis.__audioStress ?? (() => {}))(${JSON.stringify(event)}, ${args});\n    ` +
        source.slice(position);
    }
    return source;
  },
};

await build({ configFile: path.join(project, 'vite.desktop.config.ts'), plugins: [instrument] });
