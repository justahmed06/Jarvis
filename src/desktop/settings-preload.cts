import { contextBridge, ipcRenderer } from 'electron';
import type { CockpitReader, CockpitSnapshot } from './session-status.cjs';

// This window has no voice-control or PCM bridge.
const bridge: CockpitReader = {
  getCockpit: (...args: []) => ipcRenderer.invoke('cockpit:get', ...args),
  onCockpit: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: CockpitSnapshot) => listener(snapshot);
    ipcRenderer.on('cockpit:changed', receive);
    return () => ipcRenderer.removeListener('cockpit:changed', receive);
  },
};
contextBridge.exposeInMainWorld('jarvisSettings', bridge);
