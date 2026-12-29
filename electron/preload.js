/* ==========================================================================
   Taskio Desktop — electron/preload.js
   A deliberately small bridge. The renderer never receives Node.js or direct
   filesystem access; it can only call the validated database IPC handlers.
   ========================================================================== */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('taskioDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  db: {
    getAll: (store) => ipcRenderer.invoke('taskio:db:getAll', store),
    get: (store, id) => ipcRenderer.invoke('taskio:db:get', store, id),
    put: (store, record) => ipcRenderer.invoke('taskio:db:put', store, record),
    putMany: (store, records) => ipcRenderer.invoke('taskio:db:putMany', store, records),
    remove: (store, id) => ipcRenderer.invoke('taskio:db:remove', store, id),
    removeMany: (store, ids) => ipcRenderer.invoke('taskio:db:removeMany', store, ids),
    clear: (store) => ipcRenderer.invoke('taskio:db:clear', store),
    count: (store) => ipcRenderer.invoke('taskio:db:count', store),
  },
  app: {
    info: () => ipcRenderer.invoke('taskio:app:info'),
  },
  news: {
    fetchArticle: (url) => ipcRenderer.invoke('taskio:news:fetchArticle', url),
    fetchArticleMarkdown: (url) => ipcRenderer.invoke('taskio:news:fetchArticleMarkdown', url),
  },
  oauth: {
    start: (payload) => ipcRenderer.invoke('taskio:oauth:start', payload),
  },
  folderSync: {
    status: () => ipcRenderer.invoke('taskio:folderSync:status'),
    choose: () => ipcRenderer.invoke('taskio:folderSync:choose'),
    pull: () => ipcRenderer.invoke('taskio:folderSync:pull'),
    push: (text) => ipcRenderer.invoke('taskio:folderSync:push', text),
    forget: () => ipcRenderer.invoke('taskio:folderSync:forget'),
  },
});
