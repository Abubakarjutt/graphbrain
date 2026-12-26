import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  safeStorage,
  screen,
  session,
  type IpcMainInvokeEvent,
} from 'electron'
import { parseDeepLink } from './deepLink'
import { setMenu } from './menu'
import { contentSecurityPolicy, isAppUrl, ORIGIN, SCHEME, serveClient } from './protocol'
import { createTokenStore } from './tokenStore'
import { MIN_SIZE, readWindow, restoreWindow, saveWindow } from './windowState'

/** The servers in the client's settings. vite.config.ts puts them in. */
declare const SERVERS: string[]
/** Whether e2e/build.ts made this. */
declare const TEST_BUILD: boolean

// With these any program could read the page, and through it the tokens.
const debugged = ['remote-debugging-port', 'remote-debugging-pipe'].some((name) => app.commandLine.hasSwitch(name))
if (app.isPackaged && !TEST_BUILD && debugged) app.exit(1)

// Not the default, which is from the name: the app in /electron already uses "graphbrain".
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), 'com.graphbrain.app'))
}
app.enableSandbox()
// No `allowServiceWorkers`: the files are on disk already. See apps/client/src/lib/update.ts.
protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
])

let window: BrowserWindow | null = null
/** The newest one, until the person has decided about it. A page that reloads asks for it again. */
let deepLink: string | null = null

function openWindow() {
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    return
  }
  const file = join(app.getPath('userData'), 'window.json')
  const screens = screen.getAllDisplays().map(({ workArea }) => workArea)
  const { maximized, ...bounds } = restoreWindow(readWindow(file), screens)
  const opened = new BrowserWindow({
    ...bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: 'Graphbrain',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      // The defaults of Electron, written down because everything depends on them.
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })
  window = opened
  if (maximized) opened.maximize()
  opened.once('ready-to-show', () => opened.show())
  opened.on('close', () => {
    saveWindow(file, { bounds: opened.getNormalBounds(), maximized: opened.isMaximized() })
  })
  opened.on('closed', () => {
    window = null
  })
  void opened.loadURL(`${ORIGIN}/`)
}

// Any page, whatever made it ---------------------------------------------------------

app.on('web-contents-created', (_, contents) => {
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !isAppUrl(event.url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

/** Keeping the data on this device, and the button that copies an email address. */
const ALLOWED = new Set(['persistent-storage', 'clipboard-sanitized-write'])

function limitSession() {
  const { defaultSession } = session
  defaultSession.setPermissionRequestHandler((_, permission, answer, details) =>
    answer(ALLOWED.has(permission) && isAppUrl(details.requestingUrl)),
  )
  defaultSession.setPermissionCheckHandler(
    (_, permission, origin) => ALLOWED.has(permission) && isAppUrl(origin),
  )
  defaultSession.on('will-download', (event) => event.preventDefault())
}

// What the page can ask for ------------------------------------------------------------

function handle(channel: string, answer: (value: unknown) => unknown) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, value: unknown) => {
    const frame = event.senderFrame
    const allowed =
      frame !== null && frame.parent === null && frame.origin === ORIGIN && event.sender === window?.webContents
    if (!allowed) throw new Error('Not allowed.')
    return answer(value)
  })
}

function answerPage() {
  const tokens = createTokenStore(join(app.getPath('userData'), 'session.bin'), safeStorage)
  handle('token:get', () => tokens.get())
  handle('token:set', (value) => tokens.set(value))
  handle('token:clear', () => tokens.clear())
  handle('deep-link:get', () => deepLink)
  handle('deep-link:decided', (path) => {
    if (path === deepLink) deepLink = null // and not a newer one
  })
}

// The life of the app --------------------------------------------------------------------

// Before `ready`, or the link that started the app is missed. Info.plist registers the scheme.
app.on('open-url', (event, link) => {
  event.preventDefault()
  const path = parseDeepLink(link)
  if (path === null) return // not logged: it can hold a secret
  deepLink = path
  if (!app.isReady()) return
  openWindow()
  window?.webContents.send('deep-link')
})

// Two at once would share one database and one file of tokens.
if (app.requestSingleInstanceLock()) {
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  void app.whenReady().then(() => {
    protocol.handle(SCHEME, serveClient(join(__dirname, 'client'), contentSecurityPolicy(SERVERS)))
    limitSession()
    answerPage()
    setMenu({ developer: !app.isPackaged, newWindow: openWindow })
    openWindow()
    // Not earlier: without the lines above there is nothing to show.
    app.on('second-instance', openWindow)
    app.on('activate', openWindow)
  })
} else {
  app.quit()
}
