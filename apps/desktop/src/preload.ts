import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from '../../client/src/lib/desktop'

/*
 * All that the page gets from Electron. Pass on no Electron object, such as an event. The page
 * is sandboxed, so this cannot import other files when it runs.
 */
const desktop: Desktop = {
  getToken: () => ipcRenderer.invoke('token:get'),
  setToken: (value) => ipcRenderer.invoke('token:set', value),
  clearToken: () => ipcRenderer.invoke('token:clear'),
  onDeepLink(callback) {
    const ask = async () => {
      const path: unknown = await ipcRenderer.invoke('deep-link:get')
      if (typeof path === 'string') callback(path, () => void ipcRenderer.invoke('deep-link:decided', path))
    }
    ipcRenderer.on('deep-link', () => void ask())
    void ask() // one that came before the page was ready
  },
}
contextBridge.exposeInMainWorld('desktop', desktop)
