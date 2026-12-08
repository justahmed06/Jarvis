import { useEffect, useRef, useState } from 'react';
import type { DesktopSessionStatus } from '../session-status.cjs';

export function voiceState(provider: DesktopSessionStatus['provider'] | undefined, sessionId: number,
  starting: boolean, micReady: boolean, muted: boolean, processing: boolean, speaking: boolean) {
  if (provider === 'error') return 'disconnected';
  if (provider === 'live') {
    if (speaking) return 'speaking';
    if (processing) return 'processing';
    if (!micReady) return 'connecting';
    return muted ? 'muted' : 'listening';
  }
  if (starting || provider === 'connecting') return 'connecting';
  return sessionId ? 'disconnected' : 'idle';
}

const motionQuery = '(prefers-reduced-motion: reduce)';

export function useVisualMotion() {
  const [systemReduced, setSystemReduced] = useState(() => matchMedia(motionQuery).matches);
  const [motionEnabled, setMotionEnabled] = useState(false);
  useEffect(() => {
    const media = matchMedia(motionQuery);
    const changed = () => {
      setSystemReduced(media.matches);
      setMotionEnabled(false);
    };
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return { systemReduced, reduced: systemReduced && !motionEnabled,
    toggle: () => setMotionEnabled(enabled => !enabled) };
}

export function useVoiceVisual(connected: boolean, reduced: boolean, sample: (measure: boolean) => { speaking: boolean; level: number }) {
  const [speaking, setSpeaking] = useState(false);
  const level = useRef(0);
  useEffect(() => {
    function quiet() { level.current = 0; setSpeaking(false); }
    if (!connected) { quiet(); return; }
    let timer: ReturnType<typeof setInterval> | undefined;
    function frame() {
      const next = sample(!reduced);
      level.current = next.level;
      setSpeaking(next.speaking);
    }
    function update() {
      clearInterval(timer);
      if (document.hidden) {
        quiet();
      } else {
        frame();
        timer = setInterval(frame, 40);
      }
    }
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [connected, reduced, sample]);
  return { level, speaking };
}
