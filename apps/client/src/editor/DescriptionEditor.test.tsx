// @vitest-environment jsdom
import { keepFormatting, mentionsOf, plainText, textOf } from '@graphbrain/description'
import type { Editor } from '@tiptap/core'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import '../../test/editor/person' // what jsdom lacks
import type { LineBinding } from './binding'
import { DescriptionEditor, type EditorHandle } from './DescriptionEditor'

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

it('tells whoever sends the rows that it closed only when nothing is held back any more', async () => {
  const doc = description('alpha')
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  textOf(other).insert(5, ' zulu')
  const { binding, unmount, closed } = await open(doc)
  editor().view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  act(() => binding().receive(Y.encodeStateAsUpdate(other), 'row'))
  expect([binding().waiting, plainText(doc)]).toEqual([true, 'alpha'])
  let atClose: unknown
  closed.mockImplementation(() => (atClose = [binding().waiting, plainText(doc)]))
  unmount()
  expect(atClose).toEqual([false, 'alpha zulu'])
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

it('opens a link: from its form, by a click with Ctrl or Command, and for readers by a click', async () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  const doc = description('alpha')
  textOf(doc).format(0, 5, { link: { href: 'example.com' } }) // a changed app could store this
  const { setEditable } = await open(doc)
  const link = () => screen.getByText('alpha', { selector: 'a' })
  await userEvent.click(link())
  expect(opened).not.toHaveBeenCalled()
  link().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))
  expect(opened.mock.calls).toEqual([['https://example.com', '_blank', 'noopener,noreferrer']])
  selectAll()
  await userEvent.click(button('Link'))
  await userEvent.click(button('Open link'))
  expect(opened).toHaveBeenCalledTimes(2)
  setEditable(false)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  link().dispatchEvent(click)
  expect([opened.mock.calls.length, click.defaultPrevented]).toEqual([3, true]) // not opened by the browser as well
  opened.mockRestore()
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

it('can be without buttons, say what to write while it is empty, and start a mention from outside', async () => {
  const doc = description()
  const handle = { current: null as EditorHandle | null }
  const people = [{ id: 'bob', name: 'Bob Ray' }]
  render(
    <DescriptionEditor
      {...{ ref: handle, doc, onBinding: () => {}, label: 'Comment', people, editable: true }}
      toolbar={false}
      placeholder="Write a comment"
    />,
  )
  const box = await screen.findByRole('textbox', { name: 'Comment' })
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(box.getAttribute('aria-placeholder')).toBe('Write a comment')
  expect(screen.getByText('Write a comment')).toBeTruthy()
  act(() => handle.current!.mention())
  expect(screen.queryByText('Write a comment')).toBeNull()
  await userEvent.click(await screen.findByRole('option', { name: 'Bob Ray' }))
  expect(mentionsOf(textOf(doc))).toEqual(['bob'])
})

it('has a button for a mention, with a space before it behind a word', async () => {
  const doc = description('alpha')
  await open(doc)
  act(() => editor().commands.setTextSelection(6))
  await userEvent.click(button('Mention somebody'))
  expect(plainText(doc)).toBe('alpha @')
})
