/**
 * The bridge from the web page to the app. The page can describe the app and
 * ask for co-work; it gets no Node, file or process access. The main process
 * checks every request, and anything that touches files or runs a command is
 * approved in the app's own windows, which the page can't reach.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('mnueronDesktop', Object.freeze({
  app: 'mnueron-studio',
  version: '0.2.0',
  platform: process.platform,
  cowork: Object.freeze({
    state: () => ipcRenderer.invoke('cowork:state'),
    chooseFolder: () => ipcRenderer.invoke('cowork:chooseFolder'),
    run: (task: unknown) => ipcRenderer.invoke('cowork:run', task),
    stop: () => ipcRenderer.invoke('cowork:stop'),
    review: () => ipcRenderer.invoke('cowork:review'),
    undo: () => ipcRenderer.invoke('cowork:undo'),
    onActivity: (cb: (e: { text: string; costMicros: number }) => void) => {
      const on = (_e: unknown, x: { text: string; costMicros: number }) => cb(x);
      ipcRenderer.on('cowork:activity', on);
      return () => { ipcRenderer.removeListener('cowork:activity', on); };
    },
  }),
}));
