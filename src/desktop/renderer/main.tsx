import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopSessionStatus } from '../session-status.cjs';
import { VoiceAudio } from './audio.js';
import '../../client/index.css';
import './shell.css';

type Run = { audio: VoiceAudio; id?: number; captureStarted: boolean; interruptPending: boolean };

function CommandCenter() {
  const [status, setStatus] = useState<DesktopSessionStatus>();
  const [problem, setProblem] = useState('');
  const [starting, setStarting] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [diagnostics, setDiagnostics] = useState<ReturnType<VoiceAudio['diagnostics']>>();
  const current = useRef<Run | undefined>(undefined);
  const bridge = window.jarvisDesktop;

  function release() {
    const run = current.current;
    current.current = undefined;
    if (run) setDiagnostics(run.audio.diagnostics());
    run?.audio.close();
    setMicReady(false);
    setStarting(false);
  }

  function stop(message = '') {
    release();
    setProblem(message);
    void bridge?.stopVoice().catch(() => setProblem('Could not reach the desktop session controller. Close Jarvis to end the session.'));
  }

  useEffect(() => {
    if (!bridge) {
      setProblem('Desktop session controls unavailable.');
      return;
    }
    let active = true;
    const unsubscribe = bridge.onVoiceEvent((event) => {
      const run = current.current;
      if (event.type === 'status') {
        const next = event.status;
        setStatus(next);
        if (next.provider === 'disconnected' || next.provider === 'error') {
          release();
        } else if (run) {
          run.id = next.id;
          if (next.provider === 'live' && !run.captureStarted) {
            run.captureStarted = true;
            const onEnded = () => {
              if (current.current === run) stop('Microphone disconnected or capture failed. Check Windows microphone settings and start again.');
            };
            void run.audio.startCapture((pcm) => bridge.sendVoiceAudio(next.id, pcm), onEnded).then(
              () => { if (current.current === run) setMicReady(true); },
              () => { if (current.current === run) stop('Could not open the microphone. Check Windows desktop microphone access and the default input device.'); },
            );
          }
        }
      } else if (run && run.id === event.id) {
        if (event.type === 'clear') {
          run.audio.clear();
          if (event.reason === 'manual') run.interruptPending = false;
          setDiagnostics(run.audio.diagnostics());
        } else if (event.type === 'turn-ended') {
          run.audio.finishTurn();
          setDiagnostics(run.audio.diagnostics());
        } else if (!run.interruptPending) {
          run.audio.play(event.pcm);
        }
      }
    });
    void bridge.getSessionStatus().then(
      (initial) => { if (active) setStatus(initial); },
      () => { if (active) setProblem('Desktop session status unavailable.'); },
    );
    return () => {
      active = false;
      unsubscribe();
      const run = current.current;
      current.current = undefined;
      run?.audio.close();
      if (run) void bridge.stopVoice().catch(() => {});
    };
  }, [bridge]);

  async function start() {
    if (!bridge || current.current) return;
    setProblem('');
    setStarting(true);
    let run: Run | undefined;
    try {
      run = { audio: new VoiceAudio(), captureStarted: false, interruptPending: false };
      current.current = run;
      setDiagnostics(run.audio.diagnostics());
      await run.audio.resume();
      if (current.current === run) await bridge.startVoice();
    } catch {
      if (current.current === run) stop('Could not start the voice test. Check your default playback device and try again.');
    }
  }

  async function toggleMute() {
    const run = current.current;
    if (!bridge || !status || !run || !micReady) return;
    const muted = !status.muted;
    if (muted) run.audio.mute(true);
    try {
      await bridge.muteVoice(status.id, muted);
      if (!muted && current.current === run) run.audio.mute(false);
    } catch {
      stop('Could not update microphone state. The voice test stopped.');
    }
  }

  const connected = status?.provider === 'live';
  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => {
      if (current.current) setDiagnostics(current.current.audio.diagnostics());
    }, 500);
    return () => clearInterval(timer);
  }, [connected]);
  const active = starting || status?.provider === 'connecting' || connected;
  const label = status ? {
    disconnected: 'Provider disconnected',
    connecting: 'Waiting for Gemini Live setup',
    live: 'Gemini Live connected',
    error: 'Voice session failed',
  }[status.provider] : 'Checking session status';

  return (
    <main className="desktop-shell">
      <h1>Jarvis Command Center</h1>
      <p className="desktop-status">Start opens the microphone and sends audio to Google Gemini. Use a headset and speak only nonsensitive test phrases.</p>
      <p className="desktop-status" role="status">{label}</p>
      {(problem || status?.message) && <p role="alert">{problem || status?.message}</p>}
      <p className="desktop-status">Model {status?.model || 'unavailable'}. Microphone {micReady ? (status?.muted ? 'muted' : 'on') : (connected && starting ? 'opening' : 'off')}.</p>
      <p className="desktop-status">Provider turns ended {status?.turns ?? 0}. Barge-ins reported {status?.interruptions ?? 0}.</p>
      <div className="voice-controls">
        <button className="btn btn-primary" disabled={!status || active} onClick={() => void start()}>Start voice test</button>
        <button className="btn btn-secondary" disabled={!connected || !micReady} onClick={() => void toggleMute()}>
          {status?.muted ? 'Unmute' : 'Mute'}
        </button>
        <button className="btn btn-secondary" disabled={!connected} onClick={() => {
          const run = current.current;
          if (!run || !status || run.interruptPending) return;
          run.interruptPending = true;
          run.audio.clear();
          void bridge?.interruptVoice(status.id).catch(() => stop('Could not cancel playback. The voice test stopped.'));
        }}>Interrupt playback</button>
        <button className="btn btn-secondary" disabled={!active} onClick={() => stop()}>Stop</button>
      </div>
      {diagnostics && <details className="desktop-status">
        <summary>Audio diagnostics</summary>
        <p>Playback underruns {diagnostics.underruns}. Longest underrun {diagnostics.longestGapMs} ms. Peak queued audio {diagnostics.peakQueuedMs} ms.</p>
        <p>Overflowed turns {diagnostics.overflowTurns}. Dropped playback chunks {diagnostics.droppedChunks}. Dropped microphone frames {diagnostics.droppedMicFrames}.</p>
      </details>}
      {!!diagnostics?.overflowTurns && <p role="status">Playback reached its queue limit and shortened a reply. Ask for a shorter answer or interrupt playback.</p>}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<CommandCenter />);
