import { useCallback, useEffect, useRef } from 'react';
import type { JarvisDesktop } from '../session-status.cjs';
import type { AudioDiagnostics, MicrophoneChoice, PanelStatus } from '../preference-types.js';

export function usePanelStatus(bridge: JarvisDesktop | undefined, open: boolean, micReady: boolean, diagnostic?: AudioDiagnostics) {
  const microphones = useRef<MicrophoneChoice[]>([]);
  const visual = useRef<PanelStatus['visual']>(undefined);
  const available = useRef({ open, diagnostic });
  useEffect(() => { available.current = { open, diagnostic }; }, [open, diagnostic]);

  const publish = useCallback(() => {
    if (!available.current.open) return;
    void bridge?.reportPanelStatus({
      microphones: microphones.current, diagnostic: available.current.diagnostic, visual: visual.current,
    }).catch(() => {});
  }, [bridge]);

  useEffect(() => { if (open) publish(); }, [open, diagnostic, publish]);

  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices || (!open && !micReady)) return;
    let pending = true;
    let request = 0;
    async function refresh() {
      const index = ++request;
      const list = await devices.enumerateDevices().catch(() => undefined);
      if (!pending || request !== index || !list) return;
      const inputs = list.filter(device => device.kind === 'audioinput' && device.deviceId && device.label
        && !['default', 'communications'].includes(device.deviceId))
        .slice(0, 32).map(device => ({ id: device.deviceId.slice(0, 128), label: device.label.slice(0, 200) }));
      // Once Chromium exposes labels, keep the discovered choices for this
      // application run. Closing a stream can redact the next device list.
      if (list.some(device => device.kind === 'audioinput' && device.label)) microphones.current = inputs;
      publish();
    }
    void refresh();
    devices.addEventListener('devicechange', refresh);
    return () => { pending = false; devices.removeEventListener('devicechange', refresh); };
  }, [open, micReady, publish]);

  return useCallback((next: NonNullable<PanelStatus['visual']>) => {
    visual.current = next;
    publish();
  }, [publish]);
}
