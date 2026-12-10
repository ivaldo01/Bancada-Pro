const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bancada', {
  storageStatus: () => ipcRenderer.invoke('storage:status'),
});
