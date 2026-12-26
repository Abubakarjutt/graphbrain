import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

/** The native menus, which also bring the standard shortcuts of a Mac. */
export function setMenu({ developer, newWindow }: { developer: boolean; newWindow: () => void }) {
  const history = (go: 'goBack' | 'goForward') => (_: unknown, window: unknown) =>
    (window as BrowserWindow | undefined)?.webContents.navigationHistory[go]()
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [{ label: 'Open Window', accelerator: 'Cmd+N', click: newWindow }, { role: 'close' }],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: 'Cmd+[', click: history('goBack') },
        { label: 'Forward', accelerator: 'Cmd+]', click: history('goForward') },
        { role: 'reload' },
        ...(developer ? [{ role: 'toggleDevTools' } as const] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
