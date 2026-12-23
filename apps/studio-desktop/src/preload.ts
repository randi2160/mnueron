/**
 * The only bridge from the web page to the app: a read-only description of
 * the desktop shell. The page gets no Node, file or process access.
 */
import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('mnueronDesktop', Object.freeze({
  app: 'mnueron-studio',
  version: process.env.npm_package_version ?? '0.1.0',
  platform: process.platform,
}));
