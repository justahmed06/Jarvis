import { useCockpit } from './use-cockpit.js';

export function ControlPanel() {
  const { snapshot, unavailable } = useCockpit(window.jarvisSettings);
  return <main className="desktop-shell"><h1>Control Panel</h1>
    {unavailable && <p role="alert">Session status unavailable.</p>}
    {snapshot && <>
      <p>Gemini Live · {snapshot.voice.model} · {snapshot.voice.voice}</p>
      <p>Session {snapshot.voice.id} · {snapshot.voice.provider}</p>
      <p>Microphone {snapshot.micReady ? snapshot.voice.muted ? 'muted' : 'on' : 'off'}</p>
      <p>Screen capture disabled</p>
    </>}
  </main>;
}
