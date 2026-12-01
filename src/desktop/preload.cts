import { contextBridge, ipcRenderer } from 'electron';
import type { JarvisDesktop } from './session-status.cjs';

// Sandboxed preload imports only Electron at runtime.
const bridge: JarvisDesktop = {
  getSessionStatus: (...args: []) => ipcRenderer.invoke('session:get-status', ...args),
};

contextBridge.exposeInMainWorld('jarvisDesktop', bridge);
