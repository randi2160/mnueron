/** Bridge for the app's own approval windows only. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('local', Object.freeze({
  get: () => ipcRenderer.invoke('local:get'),
  done: (result: unknown) => ipcRenderer.send('local:done', result),
}));
