import { contextBridge, ipcRenderer } from 'electron';
import type { JarvisSettings, CockpitSnapshot } from './session-status.cjs';
import type { PanelStatus, Preferences } from './preference-types.js';

// This window has no voice-control or PCM bridge.
const bridge: JarvisSettings = {
  getCockpit: (...args: []) => ipcRenderer.invoke('cockpit:get', ...args),
  savePreferences: (...args: [Partial<Preferences>]) => ipcRenderer.invoke('settings:save', ...args),
  resetPreferences: (...args: []) => ipcRenderer.invoke('settings:reset', ...args),
  getPanelStatus: (...args: []) => ipcRenderer.invoke('settings:status', ...args),
  onPanelStatus: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, status: PanelStatus) => listener(status);
    ipcRenderer.on('settings:status-changed', receive);
    return () => ipcRenderer.removeListener('settings:status-changed', receive);
  },
  onCockpit: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: CockpitSnapshot) => listener(snapshot);
    ipcRenderer.on('cockpit:changed', receive);
    return () => ipcRenderer.removeListener('cockpit:changed', receive);
  },
};
contextBridge.exposeInMainWorld('jarvisSettings', bridge);
