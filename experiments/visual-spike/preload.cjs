const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('labWindow', {
  action: (name) => ipcRenderer.invoke('visual-spike:window', name),
  onVisibility: fn => {
    ipcRenderer.on('visual-spike:visible', (_event, visible) => fn(visible));
  },
});
