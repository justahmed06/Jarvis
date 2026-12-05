import { contextBridge, ipcRenderer } from 'electron';
import type { CockpitSnapshot, JarvisDesktop, Presentation, VoiceEvent } from './session-status.cjs';

// Sandboxed preload imports only Electron at runtime.
const bridge: JarvisDesktop = {
  getCockpit: (...args: []) => ipcRenderer.invoke('cockpit:get', ...args),
  onCockpit: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: CockpitSnapshot) => listener(snapshot);
    ipcRenderer.on('cockpit:changed', receive);
    return () => ipcRenderer.removeListener('cockpit:changed', receive);
  },
  setPresentation: (...args: [Presentation]) => ipcRenderer.invoke('cockpit:presentation', ...args),
  setCompanionExpanded: (...args: [boolean]) => ipcRenderer.invoke('cockpit:expand', ...args),
  setCompanionPinned: (...args: [boolean]) => ipcRenderer.invoke('cockpit:pin', ...args),
  closeCompanion: (...args: []) => ipcRenderer.invoke('cockpit:close-companion', ...args),
  openSettings: (...args: []) => ipcRenderer.invoke('cockpit:settings', ...args),
  captureReady: (...args: [number]) => ipcRenderer.invoke('voice:capture-ready', ...args),
  getSessionStatus: (...args: []) => ipcRenderer.invoke('session:get-status', ...args),
  startVoice: (...args: []) => ipcRenderer.invoke('voice:start', ...args),
  stopVoice: (...args: []) => ipcRenderer.invoke('voice:stop', ...args),
  muteVoice: (...args: [number, boolean]) => ipcRenderer.invoke('voice:mute', ...args),
  interruptVoice: (...args: [number]) => ipcRenderer.invoke('voice:interrupt', ...args),
  sendVoiceAudio: (...args: [number, Uint8Array]) => ipcRenderer.invoke('voice:audio', ...args),
  onVoiceEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, voice: VoiceEvent) => listener(voice);
    ipcRenderer.on('voice:event', receive);
    return () => ipcRenderer.removeListener('voice:event', receive);
  },
};

contextBridge.exposeInMainWorld('jarvisDesktop', bridge);
