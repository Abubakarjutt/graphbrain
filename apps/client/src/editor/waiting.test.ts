// @vitest-environment jsdom
import { plainText } from '@graphbrain/description'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Person } from '../../test/editor/person'

// Rows of others wait while the person composes. jsdom has no input method: these are its events.

const MAX_WAIT = 1000
let a: Person
let b: Person
beforeEach(async () => {
  a = await Person.open('A', { maxWait: MAX_WAIT })
  a.seed([{ text: 'alpha' }, { text: 'bravo' }])
  a.flush()
  b = await Person.open('B', { rows: a.rows })
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  a.close()
  b.close()
})
const compose = (event: 'start' | 'end') =>
  a.editor.view.dom.dispatchEvent(new CompositionEvent(`composition${event}`, { bubbles: true }))
function fromB(text: string) {
  b.typeAfter('bravo', text)
  b.flush()
  a.receive(b.rows.at(-1)!)
}

it('until shortly after the composition', () => {
  compose('start')
  fromB(' zulu')
  vi.advanceTimersByTime(MAX_WAIT / 2)
  compose('end')
  expect([a.binding.waiting, a.has('zulu')]).toEqual([true, false])
  vi.advanceTimersByTime(100)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([false, true])
})
it('also past the limit, for as long as the composition goes on', () => {
  compose('start')
  fromB(' zulu')
  vi.advanceTimersByTime(MAX_WAIT * 5)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([true, false])
})
it('past the limit, only until the first moment between two compositions', () => {
  compose('start')
  fromB(' zulu')
  vi.advanceTimersByTime(MAX_WAIT + 100)
  // The next one begins at once: no moment.
  compose('end')
  compose('start')
  vi.advanceTimersByTime(200)
  expect(a.has('zulu')).toBe(false)
  // Within the limit, 40 ms would not be enough.
  compose('end')
  vi.advanceTimersByTime(40)
  compose('start')
  expect(a.has('zulu')).toBe(true)
  // And the limit counts anew.
  fromB(' yankee')
  compose('end')
  vi.advanceTimersByTime(40)
  compose('start')
  vi.advanceTimersByTime(200)
  expect(a.has('yankee')).toBe(false)
})
/** As a click on Bold does: ProseMirror then thinks that the composition is over. */
function clickBold() {
  const { state, view } = a.editor
  view.dispatch(state.tr.setStoredMarks([state.schema.marks.bold!.create()]))
  expect(view.composing).toBe(false)
}
it('also when only ProseMirror ends the composition, for the browser goes on', () => {
  compose('start')
  fromB(' zulu')
  clickBold()
  fromB(' yankee')
  vi.advanceTimersByTime(MAX_WAIT * 3)
  expect([a.binding.waiting, a.has('zulu'), a.has('yankee')]).toEqual([true, false, false])
  compose('end')
  vi.advanceTimersByTime(100)
  expect([a.binding.waiting, a.has('zulu'), a.has('yankee')]).toEqual([false, true, true])
})
it.each([
  ['a key', () => new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })],
  ['typed text', () => new InputEvent('input', { inputType: 'insertText', data: 'x', bubbles: true })],
])('until %s that is not part of a composition, if its end was never reported', (_, event) => {
  compose('start')
  fromB(' zulu')
  a.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', isComposing: true, bubbles: true }))
  a.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 229, bubbles: true }))
  vi.advanceTimersByTime(200)
  expect(a.has('zulu')).toBe(false)
  a.editor.view.dom.dispatchEvent(event())
  vi.advanceTimersByTime(100)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([false, true])
})
it('also when a box is ticked, whose input event is not one of text', () => {
  compose('start')
  fromB(' zulu')
  a.editor.view.dom.dispatchEvent(new Event('input', { bubbles: true }))
  vi.advanceTimersByTime(200)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([true, false])
})
it.each(['undo', 'redo'] as const)('until %s changes the composed text, for the browser then drops it', (what) => {
  document.body.append(a.editor.view.dom)
  a.typeAfter('alpha', 'ni')
  if (what === 'redo') a.binding.step('undo')
  a.editor.view.focus()
  compose('start')
  fromB(' zulu')
  clickBold()
  a.binding.step(what)
  expect(a.has('ni')).toBe(what === 'redo')
  vi.advanceTimersByTime(100)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([false, true])
})
it('not after reading only, during which ProseMirror does not hear that the composition ended', () => {
  compose('start')
  a.editor.setEditable(false)
  compose('end')
  fromB(' zulu')
  a.editor.setEditable(true)
  vi.advanceTimersByTime(100)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([false, true])
})
it('not for somebody who may only read from now on', () => {
  compose('start')
  fromB(' zulu')
  a.editor.setEditable(false)
  vi.advanceTimersByTime(300)
  expect([a.binding.waiting, a.has('zulu')]).toEqual([false, true])
})
it('and never takes the focus', () => {
  document.body.append(a.editor.view.dom)
  a.editor.view.dom.focus()
  const blur = vi.fn()
  a.editor.view.dom.addEventListener('blur', blur)
  compose('start')
  fromB(' zulu')
  vi.advanceTimersByTime(MAX_WAIT * 3)
  expect(blur).not.toHaveBeenCalled()
})
it('not after the editor is closed: the document then has everything, and nothing is held back', () => {
  compose('start')
  a.typeAfter('alpha', ' mine')
  fromB(' zulu')
  expect(plainText(a.doc)).toBe('alpha mine\nbravo')
  a.editor.destroy()
  expect(a.binding.waiting).toBe(false)
  expect(plainText(a.doc)).toBe('alpha mine\nbravo zulu')
  // A row that comes later still.
  b.typeAfter('zulu', '!')
  b.flush()
  a.receive(b.rows.at(-1)!)
  expect(plainText(a.doc)).toBe('alpha mine\nbravo zulu!')
})
it('and an undo asked for right before closing does no harm', async () => {
  vi.useRealTimers()
  a.typeAfter('alpha', ' mine')
  a.editor.commands.undo()
  a.editor.destroy()
  await Promise.resolve()
  expect(plainText(a.doc)).toBe('alpha mine\nbravo')
})
