import { useEffect, useRef, useState } from 'react';
import type { Presentation } from '../session-status.cjs';
import { VoiceAudio } from './audio.js';
import { useCockpit } from './use-cockpit.js';

type Run = { audio: VoiceAudio; id?: number; captureStarted: boolean; interruptPending: boolean; nextCaption: boolean };

export function useVoiceController() {
  const bridge = window.jarvisDesktop;
  const { snapshot, unavailable } = useCockpit(bridge);
  const status = snapshot?.voice;
  const [problem, setProblem] = useState('');
  const [starting, setStarting] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [diagnostics, setDiagnostics] = useState<ReturnType<VoiceAudio['diagnostics']>>();
  const [caption, setCaption] = useState('');
  const [processing, setProcessing] = useState(false);
  const [visualRevision, setVisualRevision] = useState(0);
  const current = useRef<Run | undefined>(undefined);

  function release() {
    const run = current.current;
    current.current = undefined;
    if (run) setDiagnostics(run.audio.diagnostics());
    run?.audio.close();
    setCaption('');
    setProcessing(false);
    setVisualRevision(previous => previous + 1);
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
    const unsubscribe = bridge.onVoiceEvent((event) => {
      const run = current.current;
      if (event.type === 'status') {
        const next = event.status;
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
              async () => {
                if (current.current !== run) return;
                setMicReady(true);
                try { await bridge.captureReady(next.id); }
                catch { if (current.current === run) stop('Microphone status unavailable. The session stopped.'); }
              },
              () => { if (current.current === run) stop('Could not open the microphone. Check Windows desktop microphone access and the default input device.'); },
            );
          }
        }
      } else if (run && run.id === event.id) {
        if (event.type === 'clear') {
          run.audio.clear();
          setVisualRevision(previous => previous + 1);
          run.nextCaption = true;
          setCaption('');
          if (event.reason === 'manual') run.interruptPending = false;
          setDiagnostics(run.audio.diagnostics());
        } else if (event.type === 'turn-ended') {
          run.audio.finishTurn();
          run.nextCaption = true;
          setDiagnostics(run.audio.diagnostics());
        } else if (event.type === 'processing') {
          setProcessing(event.active);
        } else if (!run.interruptPending && event.type === 'caption') {
          const fresh = run.nextCaption;
          run.nextCaption = false;
          setCaption(previous => fresh ? event.text : previous + event.text);
        } else if (!run.interruptPending && event.type === 'audio') {
          run.audio.play(event.pcm);
        }
      }
    });
    return () => {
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
      const audio = new VoiceAudio(() => {
        if (current.current?.audio === audio) setDiagnostics(audio.diagnostics());
      });
      run = { audio, captureStarted: false, interruptPending: false, nextCaption: true };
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

  function interrupt() {
    const run = current.current;
    if (!run || !status || run.interruptPending) return;
    run.interruptPending = true;
    run.audio.clear(true);
    setVisualRevision(previous => previous + 1);
    run.nextCaption = true;
    setCaption('');
    setProcessing(false);
    setDiagnostics(run.audio.diagnostics());
    void bridge?.interruptVoice(status.id).catch(() => stop('Could not cancel playback. The voice test stopped.'));
  }

  async function setPresentation(mode: Presentation) {
    current.current?.audio.prepareForResize();
    await bridge?.setPresentation(mode);
  }

  async function setCompanionExpanded(expanded: boolean) {
    current.current?.audio.prepareForResize();
    await bridge?.setCompanionExpanded(expanded);
  }

  return { bridge, setPresentation, setCompanionExpanded, snapshot, status, problem: problem || (unavailable ? 'Desktop status unavailable.' : ''), setProblem,
    caption, processing, visualRevision, current, starting, micReady, diagnostics, start, stop, toggleMute, interrupt };
}
