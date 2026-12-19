const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('brrr', {
  request: (request) => ipcRenderer.invoke('database:request', request),
  config: id => ipcRenderer.invoke('profiles:config', id),
  pickFile: () => ipcRenderer.invoke('profiles:file'),
  profiles: () => ipcRenderer.invoke('profiles:list'),
  save: (profile) => ipcRenderer.invoke('profiles:save', profile),
  remove: (id) => ipcRenderer.invoke('profiles:remove', id),
  export: (csv) => ipcRenderer.invoke('result:export', csv),
  window: (action) => ipcRenderer.invoke('window:action', action),
  platform: process.platform
});
