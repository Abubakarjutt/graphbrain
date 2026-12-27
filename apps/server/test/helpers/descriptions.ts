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
