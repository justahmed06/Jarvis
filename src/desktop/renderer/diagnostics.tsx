import type { AudioDiagnostics } from '../preference-types.js';

export function DiagnosticReadout({ diagnostics }: { diagnostics: AudioDiagnostics }) {
  return <dl>
    <div><dt>Playback latency estimate</dt><dd>{diagnostics.playbackLatencyMs === undefined ? 'Pending' : diagnostics.playbackLatencyMs + ' ms'}</dd></div>
    <div><dt>Queued / peak audio</dt><dd>{diagnostics.queuedMs} / {diagnostics.peakQueuedMs} ms</dd></div>
    <div><dt>Peak reserved buffer</dt><dd>{Math.ceil(diagnostics.peakReservedBytes / 1024)} KiB</dd></div>
    <div><dt>Underruns / longest</dt><dd>{diagnostics.underruns} / {diagnostics.longestGapMs} ms</dd></div>
    <div><dt>Queued / late underruns</dt><dd>{diagnostics.queuedUnderruns} / {diagnostics.lateAudioUnderruns}</dd></div>
    <div><dt>Manual interruptions</dt><dd>{diagnostics.manualInterruptions}</dd></div>
    <div><dt>Overflowed turns</dt><dd>{diagnostics.overflowTurns}</dd></div>
    <div><dt>Dropped playback / mic</dt><dd>{diagnostics.droppedChunks} / {diagnostics.droppedMicFrames}</dd></div>
    <div><dt>Mic sent / flushed / suppressed / rejected</dt><dd>{diagnostics.sentMicFrames} / {diagnostics.flushedMicFrames} / {diagnostics.suppressedMicFrames} / {diagnostics.rejectedMicFrames}</dd></div>
    <div><dt>Mic awaiting acknowledgement</dt><dd>{diagnostics.pendingMicFrames}</dd></div>
  </dl>;
}
