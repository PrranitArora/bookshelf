const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  loadLibrary:     ()            => ipcRenderer.invoke('library:load'),
  saveLibrary:     (list)        => ipcRenderer.invoke('library:save', list),
  scanLibrary:     ()            => ipcRenderer.invoke('library:scan'),

  bookRead:        (file)        => ipcRenderer.invoke('book:read', file),
  deleteBook:      (id)          => ipcRenderer.invoke('book:delete', id),

  loadNotesFile:   (id)          => ipcRenderer.invoke('notes:loadFile', id),
  saveNotesFile:   (id, text)    => ipcRenderer.invoke('notes:saveFile', id, text),
  openNotesExternally: (id)      => ipcRenderer.invoke('notes:openExternally', id),

  saveThumb:       (id, dataUrl) => ipcRenderer.invoke('thumb:save', id, dataUrl),
  thumbUrl:        (id)          => ipcRenderer.invoke('thumb:url', id),

  getDataDir:      ()            => ipcRenderer.invoke('paths:dataDir'),
  openDataDir:     ()            => ipcRenderer.invoke('paths:openDataDir'),
  openLibraryDir:  ()            => ipcRenderer.invoke('paths:openLibraryDir'),

  onWindowFocused: (cb)          => ipcRenderer.on('window:focused', () => cb())
});
