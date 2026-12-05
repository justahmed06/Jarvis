import { useEffect, useState } from 'react';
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

const quiet = { speaking: false, level: 0, animate: false };

export function useVoiceVisual(connected: boolean, sample: (measure: boolean) => { speaking: boolean; level: number }) {
  const [visual, setVisual] = useState(quiet);
  useEffect(() => {
    if (!connected) { setVisual(quiet); return; }
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setInterval> | undefined;
    function frame() {
      const next = sample(!motion.matches);
      const level = Math.round(next.level * 24) / 24;
      setVisual(previous => previous.speaking === next.speaking && previous.level === level && previous.animate === !motion.matches
        ? previous : { speaking: next.speaking, level, animate: !motion.matches });
    }
    function update() {
      clearInterval(timer);
      if (document.hidden) {
        setVisual(quiet);
      } else {
        frame();
        timer = setInterval(frame, 40);
      }
    }
    update();
    document.addEventListener('visibilitychange', update);
    motion.addEventListener('change', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', update);
    };
  }, [connected, sample]);
  return visual;
}
