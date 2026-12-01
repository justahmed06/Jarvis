import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopSessionStatus } from '../session-status.cjs';
import '../../client/index.css';
import './shell.css';

function CommandCenter() {
  const [status, setStatus] = useState<DesktopSessionStatus['provider'] | 'loading' | 'unavailable'>('loading');
  useEffect(() => {
    const bridge = window.jarvisDesktop;
    if (!bridge) {
      setStatus('unavailable');
      return;
    }
    let active = true;
    void bridge.getSessionStatus().then(
      ({ provider }) => { if (active) setStatus(provider); },
      () => { if (active) setStatus('unavailable'); },
    );
    return () => { active = false; };
  }, []);

  const label = {
    disconnected: 'Provider disconnected',
    unavailable: 'Session status unavailable',
    loading: 'Checking session status',
  }[status];

  return (
    <main className="desktop-shell">
      <h1>Jarvis Command Center</h1>
      <p className="desktop-status" role="status">{label}</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<CommandCenter />);
