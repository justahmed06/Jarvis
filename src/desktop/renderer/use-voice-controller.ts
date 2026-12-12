import { useEffect, useRef, useState } from 'react';
import type { Presentation } from '../session-status.cjs';
import { VoiceAudio } from './audio.js';
import { useCockpit } from './use-cockpit.js';
import type { MicrophoneChoice } from '../preference-types.js';

type Run = { audio: VoiceAudio; id?: number; captureStarted: boolean; interruptPending: boolean; nextCaption: boolean; microphone?: MicrophoneChoice };

export function useVoiceController() {
  const bridge = window.jarvisDesktop;
  const { snapshot, unavailable } = useCockpit(bridge);
  const status = snapshot?.voice;
  const [problem, setProblem] = useState('');
  const [missingInput, setMissingInput] = useState<MicrophoneChoice>();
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
    if (run) {
      setDiagnostics(run.audio.diagnostics());
      // The final worklet report can add losses queued at Stop. Show them unless a new run started.
      void run.audio.close().then(() => { if (!current.current) setDiagnostics(run.audio.diagnostics()); });
    }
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
            void run.audio.startCapture((pcm) => bridge.sendVoiceAudio(next.id, pcm), onEnded, run.microphone?.id).then(
              async () => {
                if (current.current !== run) return;
                setMicReady(true);
                try { await bridge.captureReady(next.id); }
                catch { if (current.current === run) stop('Microphone status unavailable. The session stopped.'); }
              },
              (error: unknown) => {
                if (current.current !== run) return;
                if (run.microphone && error instanceof DOMException && ['NotFoundError', 'OverconstrainedError'].includes(error.name)) {
                  setMissingInput(run.microphone);
                  stop();
                } else {
                  stop('Could not open the microphone. Check Windows desktop microphone access and the selected input device.');
                }
              },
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
      void run?.audio.close();
      if (run) void bridge.stopVoice().catch(() => {});
    };
  }, [bridge]);

  async function start() {
    if (!bridge || current.current) return;
    setProblem('');
    setMissingInput(undefined);
    setStarting(true);
    let run: Run | undefined;
    try {
      const audio = new VoiceAudio(() => {
        if (current.current?.audio === audio) setDiagnostics(audio.diagnostics());
      });
      run = { audio, captureStarted: false, interruptPending: false, nextCaption: true,
        microphone: snapshot?.preferences.microphone ?? undefined };
      current.current = run;
      setDiagnostics(run.audio.diagnostics());
      await run.audio.resume();
      if (current.current === run) await bridge.startVoice();
    } catch {
      if (current.current === run) stop('Could not start the voice test. Check your default playback device and try again.');
    }
  }

  async function useDefaultMicrophone() {
    try {
      await bridge?.useDefaultMicrophone();
      // The recovery prompt follows the saved preference in the cockpit snapshot.
      setProblem('');
    } catch { setProblem('Could not save the Windows default microphone.'); }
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

  const missingMicrophone = missingInput && missingInput.id === snapshot?.preferences.microphone?.id;
  const deviceProblem = missingMicrophone
    ? `The selected microphone (${missingInput.label}) is unavailable. Select another input in the Control Panel or use the Windows default.`
    : '';
  return { bridge, setPresentation, setCompanionExpanded, snapshot, status,
    problem: problem || deviceProblem || (unavailable ? 'Desktop status unavailable.' : ''), setProblem,
    caption, processing, visualRevision, current, starting, micReady, diagnostics, start, stop, toggleMute, interrupt,
    missingMicrophone, useDefaultMicrophone };
}
