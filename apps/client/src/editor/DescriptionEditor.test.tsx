// @vitest-environment jsdom
import { keepFormatting, plainText, textOf } from '@graphbrain/description'
import type { Editor } from '@tiptap/core'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import '../../test/editor/person' // what jsdom lacks
import type { LineBinding } from './binding'
import { DescriptionEditor } from './DescriptionEditor'

afterEach(cleanup)
HTMLElement.prototype.showPopover = function () {}

/** A description that somebody else wrote. */
function description(...lines: string[]) {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  doc.transact(() => {
    lines.forEach((line, i) => {
      text.insert(text.length, line)
      text.insertEmbed(text.length, { l: `line${i}` })
    })
  }, 'row')
  return doc
}
async function open(doc: Y.Doc, { editable = true } = {}) {
  const written = vi.fn()
  doc.on('update', (_: Uint8Array, origin: unknown) => origin !== 'row' && written())
  const bindings: LineBinding[] = []
  const closed = vi.fn()
  const onBinding = (binding: LineBinding) => {
    bindings.push(binding)
    return closed
  }
  const element = (canEdit: boolean) => (
    <StrictMode>
      <DescriptionEditor doc={doc} onBinding={onBinding} label="Description" people={[]} editable={canEdit} />
    </StrictMode>
  )
  const page = render(element(editable))
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Description' }).textContent).toBe(plainText(doc).replaceAll('\n', '')),
  )
  return {
    ...page,
    written,
    closed,
    binding: () => bindings.at(-1)!,
    setEditable: (can: boolean) => page.rerender(element(can)),
  }
}
const button = (name: string) => screen.getByRole('button', { name })
/** Tiptap puts the editor on its element. */
const editor = () => (screen.getByRole('textbox', { name: 'Description' }) as HTMLElement & { editor: Editor }).editor
const selectAll = () => act(() => editor().commands.setTextSelection({ from: 1, to: 6 }))

it('shows the description, and writes nothing by opening it', async () => {
  const { written, unmount, closed } = await open(description('alpha', 'bravo'))
  expect(written).not.toHaveBeenCalled()
  const before = closed.mock.calls.length
  unmount()
  expect(closed).toHaveBeenCalledTimes(before + 1)
})

it('formats what is selected, and shows what is on', async () => {
  const doc = description('alpha')
  const { binding } = await open(doc)
  selectAll()
  expect(button('Bold').getAttribute('aria-pressed')).toBe('false')
  await userEvent.click(button('Bold'))
  expect(button('Bold').getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(button('Checklist'))
  await userEvent.click(button('Indent more'))
  expect(textOf(doc).toDelta()[0]).toEqual({ insert: 'alpha', attributes: { bold: {} } })
  expect(Object.fromEntries(binding().kinds.entries())).toEqual({ 'line0:kind': 'check', 'line0:indent': 1 })
  expect(button('Undo').getAttribute('aria-disabled')).toBeNull()
})

it('says why something cannot be used', async () => {
  await open(description('alpha'))
  expect(button('Undo').getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByText('Nothing of yours to undo')).toBeTruthy()
  selectAll()
  await userEvent.click(button('Code block'))
  expect(button('Bold').getAttribute('aria-disabled')).toBe('true')
  expect(button('Undo').getAttribute('aria-disabled')).toBeNull()
})

it('is one Tab stop, with arrow keys along the buttons', async () => {
  await open(description('alpha'))
  const stops = () => screen.getAllByRole('button').filter((el) => el.tabIndex === 0)
  expect(stops()).toEqual([button('Bold')])
  act(() => button('Bold').focus())
  await userEvent.keyboard('{ArrowRight}')
  expect(document.activeElement).toBe(button('Italic'))
  expect(stops()).toEqual([button('Italic')])
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
  expect(document.activeElement).toBe(button('Redo'))
  await userEvent.keyboard('{Home}')
  expect(document.activeElement).toBe(button('Bold'))
})

it('makes a link of the selection, not to an unsafe address, and removes it', async () => {
  const doc = description('alpha')
  await open(doc)
  const link = () => textOf(doc).toDelta()[0].attributes?.link?.href
  selectAll()
  await userEvent.click(button('Link'))
  const field = screen.getByRole('textbox', { name: 'Address' })
  await userEvent.type(field, 'javascript:alert(1)')
  await userEvent.click(button('Add link'))
  expect(screen.getByRole('alert').textContent).toContain('Enter a web')
  expect(link()).toBeUndefined()
  await userEvent.clear(field)
  await userEvent.type(field, 'example.com{Enter}')
  expect(link()).toBe('https://example.com')
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(button('Link'))
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' }).value).toBe('https://example.com')
  await userEvent.click(button('Remove link'))
  expect(link()).toBeUndefined()
})

it('lets a reader look and not change, also when that changes while it is open', async () => {
  const doc = description('alpha')
  doc.getMap('kinds').set('line0:kind', 'check')
  const { written, setEditable } = await open(doc, { editable: false })
  const text = screen.getByRole('textbox', { name: 'Description' })
  const box = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Done' })
  expect([
    screen.queryByRole('toolbar'),
    text.getAttribute('contenteditable'),
    text.getAttribute('aria-readonly'),
    box().disabled,
  ]).toEqual([null, 'false', 'true', true])
  setEditable(true)
  expect([text.getAttribute('contenteditable'), text.getAttribute('aria-readonly'), box().disabled]).toEqual([
    'true',
    'false',
    false,
  ])
  expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeTruthy()
  setEditable(false)
  expect(box().disabled).toBe(true)
  expect(written).not.toHaveBeenCalled()
})
