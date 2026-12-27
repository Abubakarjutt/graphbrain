import { randomUUID } from 'node:crypto'
import { encodeRow, keepFormatting, loadDescription, textOf } from '@graphbrain/description'
import * as Y from 'yjs'
import type { Person } from './app'
import { sql } from './db'

export type Place = { orgId: string; projectId: string; taskId: string }

/** The rows of a description as devices have them, the oldest first. */
export const rowsOf = async (taskId: string) =>
  (
    await sql<{ data: string }[]>`
      select data from task_updates where task_id = ${taskId} order by created_at, id`
  ).map((row) => row.data)

/** Somebody's open description. Every edit gives its row, which is not stored yet. */
export function openWith(rows: string[]) {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(loadDescription(rows)), 'row')
  let last = ''
  doc.on('update', (update: Uint8Array) => (last = encodeRow(update)))
  const edit = (change: (text: Y.Text) => void) => {
    doc.transact(() => change(text))
    return last
  }
  return {
    ...{ doc, edit },
    type: (words: string, at = text.length) => edit((t) => t.insert(at, words)),
    cut: (at: number, length: number) => edit((t) => t.delete(at, length)),
  }
}

/** Stores a row as the server does for somebody, at that time. */
export async function store(place: Place, by: Person, data: string, at: Date): Promise<string> {
  const id = randomUUID()
  await sql`insert into task_updates
      (id, org_id, project_id, task_id, data, author_membership_id, created_at)
    values (${id}, ${place.orgId}, ${place.projectId}, ${place.taskId}, ${data},
      ${by.membershipId}, ${at})`
  return id
}

/**
 * Rows of two people that show "Start. !Important.", but only "Start. " once they are one row. The
 * member hangs a letter between the manager's text and something nested, and then deletes that. An open
 * description for each, so that the rows can also be sent one by one.
 */
export function hangingRows() {
  const [ann, bob] = [openWith([]), openWith([])]
  const pass = (row: string, to: typeof ann) => {
    Y.applyUpdate(to.doc, Buffer.from(row, 'base64'), 'other')
    return row
  }
  const start = pass(ann.type('Start. '), bob)
  const nested = pass(
    bob.edit((text) => {
      const inner = new Y.Text()
      text.doc!.getMap('kinds').set('a', inner)
      inner.insert(0, 'c')
    }),
    ann,
  )
  const [her, his] = [ann.doc.clientID, bob.doc.clientID]
  /** A number as Yjs writes it: seven bits in a byte, the lowest first. */
  const bytes = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...bytes(Math.floor(n / 128))])
  const letter = [4 | 0x80 | 0x40, ...[her, 6, his, 1].flatMap(bytes), 1, '!'.charCodeAt(0)]
  const forged = encodeRow(Uint8Array.from([1, 1, ...bytes(his), 2, ...letter, 0]))
  pass(forged, ann)
  pass(forged, bob)
  const words = ann.type('Important.')
  const gone = bob.edit((text) => text.doc!.getMap('kinds').delete('a'))
  return { start, nested, all: [start, nested, forged, words, gone] }
}
