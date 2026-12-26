import { expect, it } from 'vitest'
import { restoreWindow } from './windowState'

const SCREEN = { x: 0, y: 25, width: 1440, height: 875 }
const bounds = { x: 100, y: 80, width: 1000, height: 700 }

it('restores where the window was', () => {
  expect(restoreWindow({ bounds, maximized: true }, [SCREEN])).toEqual({ ...bounds, maximized: true })
})

it.each([
  ['a screen that is gone', { ...bounds, x: 3000 }],
  ['above the screen', { ...bounds, y: -300 }],
  ['almost below the screen', { ...bounds, y: 880 }],
])('keeps only the size when it was on %s', (_, saved) => {
  const { width, height } = bounds
  expect(restoreWindow({ bounds: saved }, [SCREEN])).toEqual({ width, height, maximized: false })
})

it.each([null, 'x', {}, { bounds: {} }, { bounds: { ...bounds, x: '1' } }, { bounds: { ...bounds, width: 1e99 } }])(
  'uses the usual size for what cannot be read: %j',
  (saved) => {
    expect(restoreWindow(saved, [SCREEN])).toEqual({ width: 1280, height: 820, maximized: false })
  },
)

it('is never too small to use', () => {
  expect(restoreWindow({ bounds: { ...bounds, width: 1, height: 1 } }, [SCREEN])).toMatchObject({ width: 720, height: 480 })
})
