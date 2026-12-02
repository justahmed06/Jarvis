import { createRoot } from 'react-dom/client';
import { useVoiceController } from './use-voice-controller.js';
import { ControlPanel } from './settings.js';
import '../../client/index.css';
import './shell.css';

function PrimaryWindow() {
  const { bridge, setPresentation, snapshot, status, problem, setProblem, starting, micReady, diagnostics, start, stop, toggleMute, interrupt } = useVoiceController();
  const compact = snapshot?.mode === 'companion';
  const windowError = () => setProblem('Could not update the desktop window.');
  const connected = status?.provider === 'live';
  const active = starting || status?.provider === 'connecting' || connected;
  const label = status ? {
    disconnected: 'Provider disconnected',
    connecting: 'Waiting for Gemini Live setup',
    live: 'Gemini Live connected',
    error: 'Voice session failed',
  }[status.provider] : 'Checking session status';

  return (
    <main className={compact ? "desktop-shell compact" : "desktop-shell"}>
      <header>
        <h1>{compact ? 'Jarvis Companion' : 'Jarvis Command Center'}</h1>
        <button onClick={() => void setPresentation(compact ? 'command' : 'companion').catch(windowError)}>
          {compact ? 'Command Center' : 'Floating Companion'}
        </button>
        <button onClick={() => void bridge?.openSettings().catch(windowError)}>Settings</button>
      </header>
      {(!compact || !active) && <p className="desktop-status">Start opens the microphone and sends audio to Google Gemini. Use a headset and speak only nonsensitive test phrases.</p>}
      <p className="desktop-status" role="status">{label}</p>
      {(problem || status?.message) && <p role="alert">{problem || status?.message}</p>}
      <p className="desktop-status">Session {status?.id ?? 0}. Model {status?.model || 'unavailable'}. Voice {status?.voice || 'unavailable'}. Microphone {micReady ? (status?.muted ? 'muted' : 'on') : (connected && starting ? 'opening' : 'off')}.</p>
      <p className="desktop-status">Provider turns ended {status?.turns ?? 0}. Barge-ins reported {status?.interruptions ?? 0}.</p>
      <div className="voice-controls">
        <button className="btn btn-primary" disabled={!status || active} onClick={() => void start()}>
          {status?.id && !active ? 'Reconnect (new conversation)' : 'Start voice test'}
        </button>
        <button className="btn btn-secondary" disabled={!connected || !micReady} onClick={() => void toggleMute()}>
          {status?.muted ? 'Unmute' : 'Mute'}
        </button>
        <button className="btn btn-secondary" disabled={!connected} onClick={interrupt}>Interrupt playback</button>
        <button className="btn btn-secondary" disabled={!active} onClick={() => stop()}>Stop</button>
      </div>
      {!compact && diagnostics && <section className="desktop-status" aria-label="Audio diagnostics">
        <h2>Audio diagnostics</h2>
        <p>Latest reply playback latency estimate {diagnostics.playbackLatencyMs === undefined ? 'pending' : `${diagnostics.playbackLatencyMs} ms`} from audio receipt to device presentation.</p>
        <p>Queued audio {diagnostics.queuedMs} ms. Peak {diagnostics.peakQueuedMs} ms. Peak reserved buffer {Math.ceil(diagnostics.peakReservedBytes / 1024)} KiB.</p>
        <p>Playback underruns {diagnostics.underruns}. Longest underrun {diagnostics.longestGapMs} ms. Manual interruptions {diagnostics.manualInterruptions}.</p>
        <p>Underruns with audio already queued {diagnostics.queuedUnderruns}. Underruns with audio received after the playback deadline {diagnostics.lateAudioUnderruns}.</p>
        <p>Overflowed turns {diagnostics.overflowTurns}. Dropped playback chunks {diagnostics.droppedChunks}. Dropped microphone frames {diagnostics.droppedMicFrames}.</p>
      </section>}
      {!!diagnostics?.overflowTurns && <p role="status">Playback reached its queue limit and shortened a reply. Ask for a shorter answer or interrupt playback.</p>}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(window.jarvisSettings ? <ControlPanel /> : <PrimaryWindow />);
