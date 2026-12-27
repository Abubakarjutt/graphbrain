// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Person, type SeedLine } from '../../test/editor/person'

let person: Person
async function open(...lines: SeedLine[]) {
  person = await Person.open('A')
  person.seed(lines)
}
afterEach(() => person.close())

/** A key as the browser sends it. True if the editor used it. */
function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  person.editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}
/** Typing, as far as the rules for typed text see it. */
function type(text: string) {
  const { view } = person.editor
  for (const char of text) {
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(char, from, to)
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert))) view.dispatch(insert())
  }
}
const lines = () =>
  person.editor.state.doc.content.content.map(
    ({ attrs, textContent }) => `${attrs.kind}${attrs.indent || ''}|${textContent}`,
  )

describe('keys', () => {
  it('Enter, typing and Enter again work on what is there by then', async () => {
    await open({ kind: 'bullet', text: 'a' })
    person.caretAfter('a')
    for (const text of ['b', 'c']) {
      press('Enter')
      type(text)
    }
    press('Tab')
    expect(lines()).toEqual(['bullet|a', 'bullet|b', 'bullet1|c'])
    press('Tab', { shiftKey: true })
    expect(lines().at(-1)).toBe('bullet|c')
  })
  it('Tab leaves after Escape, in either direction, until something else is pressed', async () => {
    await open({ text: 'a' })
    person.caretAfter('a')
    expect(press('Escape')).toBe(true)
    expect(press('Tab')).toBe(false)
    press('Shift', { shiftKey: true })
    expect(press('Tab', { shiftKey: true })).toBe(false)
    expect(lines()).toEqual(['text|a'])
    expect(press('Escape'), 'the second Escape is for what is around the editor').toBe(false)
    press('ArrowLeft')
    expect(press('Tab')).toBe(true)
    expect(lines()).toEqual(['text1|a'])
  })
  it.each([
    ['- ', 'bullet'],
    ['1. ', 'number'],
  ])('"%s" at the start makes a list; Backspace gives it back', async (typed, kind) => {
    await open({ text: '' })
    person.editor.commands.setTextSelection(1)
    type(typed)
    expect(lines()).toEqual([`${kind}|`])
    press('Backspace')
    expect(lines()).toEqual([`text|${typed}`])
    type('x')
    expect(lines()).toEqual([`text|${typed}x`])
  })
  it('does so nowhere else', async () => {
    await open({ kind: 'code', text: '' }, { text: 'x' })
    person.editor.commands.setTextSelection(1)
    type('- ')
    person.caretAfter('x')
    type('- 1. ')
    expect(lines()).toEqual(['code|- ', 'text|x- 1. '])
  })
})
