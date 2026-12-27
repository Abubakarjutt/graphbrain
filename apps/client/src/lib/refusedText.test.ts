import { encodeRow, textOf } from '@graphbrain/description'
import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { refusedText } from './refusedText'

/** Somebody who writes rows on top of others. */
function writer(rows: string[]) {
  const doc = new Y.Doc()
  for (const row of rows) Y.applyUpdate(doc, Uint8Array.from(atob(row), (c) => c.charCodeAt(0)))
  return (edit: (text: Y.Text) => void) => {
    const before = Y.encodeStateVector(doc)
    doc.transact(() => edit(textOf(doc)))
    return encodeRow(Y.encodeStateAsUpdate(doc, before))
  }
}
const server = [
  writer([])((text) => {
    text.insert(0, 'Intro')
    text.insertEmbed(5, { l: 'a' })
    text.insert(6, 'Plan')
    text.insertEmbed(10, { l: 'b' })
  }),
]

it('gives the lines that the refused rows made, in the server’s text', () => {
  const write = writer(server)
  const rows = [write((text) => text.insert(10, ' for')), write((text) => text.insert(14, ' May'))]
  expect(refusedText(server, rows)).toBe('Plan for May')
})

it('gives what was typed when the server’s text is not on this device any more', () => {
  const write = writer(server)
  const rows = [write((text) => text.insert(10, ' for')), write((text) => text.insert(14, ' May'))]
  expect(refusedText([], rows)).toBe(' for May')
})

it('is empty when text was only deleted, or cannot be read', () => {
  expect(refusedText(server, [writer(server)((text) => text.delete(6, 5))])).toBe('')
  expect(refusedText(server, ['%%%'])).toBe('')
})
