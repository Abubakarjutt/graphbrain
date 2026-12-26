import { readFileSync, writeFileSync } from 'node:fs'

export type Bounds = { x: number; y: number; width: number; height: number }
export type WindowState = { bounds: Bounds; maximized: boolean }

export const MIN_SIZE = { width: 720, height: 480 }
const DEFAULT_SIZE = { width: 1280, height: 820 }
/** How much of the window must be on a screen, so that it can be seen and moved. */
const VISIBLE = 100

/** `screens`: the usable areas of the screens that are connected now. */
export function restoreWindow(saved: unknown, screens: Bounds[]): Partial<Bounds> & { maximized: boolean } {
  const { bounds, maximized } = (saved ?? {}) as Partial<WindowState>
  const numbers = bounds && [bounds.x, bounds.y, bounds.width, bounds.height]
  if (!numbers?.every(Number.isSafeInteger)) return { ...DEFAULT_SIZE, maximized: false }
  const { x, y } = bounds!
  const width = Math.max(bounds!.width, MIN_SIZE.width)
  const height = Math.max(bounds!.height, MIN_SIZE.height)
  const visible = screens.some(
    (screen) =>
      Math.min(x + width, screen.x + screen.width) - Math.max(x, screen.x) >= VISIBLE &&
      y >= screen.y && // the title bar
      y <= screen.y + screen.height - VISIBLE,
  )
  // Without a position it is centred, for example when a screen is gone.
  return { width, height, ...(visible ? { x, y } : {}), maximized: maximized === true }
}

export function readWindow(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** At once, because the app may be quitting. */
export function saveWindow(file: string, state: WindowState) {
  try {
    writeFileSync(file, JSON.stringify(state))
  } catch (error) {
    console.error('The window size could not be saved:', error)
  }
}
