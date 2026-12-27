'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  onState: (cb) => {
    const fn = (_event, state) => cb(state);
    ipcRenderer.on('state', fn);
    return () => ipcRenderer.removeListener('state', fn);
  },
  onPlayer: (cb) => {
    const fn = (_event, msg) => cb(msg);
    ipcRenderer.on('player', fn);
    return () => ipcRenderer.removeListener('player', fn);
  },
  playerEvent: (ev) => ipcRenderer.send('player:event', ev),
  command: (cmd) => ipcRenderer.invoke('player:command', cmd),
  addFiles: () => ipcRenderer.invoke('library:add-files'),
  addFolder: () => ipcRenderer.invoke('library:add-folder'),
  removeTrack: (id) => ipcRenderer.invoke('library:remove', id),
  clearLibrary: () => ipcRenderer.invoke('library:clear'),
  selectTrack: (id) => ipcRenderer.invoke('track:select', id),
  playTrack: (id) => ipcRenderer.invoke('track:play', id),
  pickCover: () => ipcRenderer.invoke('tags:pick-cover'),
  saveTags: (id, payload) => ipcRenderer.invoke('tags:save', id, payload),
  updateOverlay: (patch) => ipcRenderer.invoke('overlay:update', patch),
  toggleOverlayWindow: () => ipcRenderer.invoke('overlay:toggle-window'),
  copy: (text) => ipcRenderer.invoke('app:copy', text),
});
