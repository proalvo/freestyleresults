// Exposes a minimal, explicit API to the launcher window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  getState: () => ipcRenderer.invoke('launcher:state'),
  setPort: (port) => ipcRenderer.invoke('launcher:setPort', port),
  openUi: () => ipcRenderer.invoke('launcher:open'),
  quit: () => ipcRenderer.invoke('launcher:quit')
});
