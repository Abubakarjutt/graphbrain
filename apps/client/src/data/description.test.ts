import { decodeRow, deviceRow, encodeRow, loadDescription, plainText, textOf } from '@graphbrain/description'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { onServer, projectDevice, receive, task, type ProjectDevice } from '../../test/projects'
import { LineBinding } from '../editor/binding'
import { MAX_ROW, openDescription, type OpenDescription } from './description'
import { nextUpload, setDescriptionsAside } from './queue'

let on: ProjectDevice
const opened: OpenDescription[] = []
beforeEach(async () => {
  on = await projectDevice()
  await receive(on.db, [task('t1', { assignee_membership_id: 'me' })])
})
afterEach(async () => {
  for (const one of opened.splice(0)) await one.close()
})

/** Rows of somebody else, each of which adds a line. */
function rowsOf(...lines: string[]) {
  const doc = new Y.Doc()
  return lines.map((line, n) => {
    const before = Y.encodeStateVector(doc)
    const text = textOf(doc)
    doc.transact(() => {
      text.insert(text.length, line)
      text.insertEmbed(text.length, { l: `line-${n}` })
    })
    return encodeRow(Y.encodeStateAsUpdate(doc, before))
  })
}
const row = (id: string, data: string): Parameters<typeof receive>[1][number] => [
  'task_updates',
  { id, org_id: 'o1', project_id: 'p1', task_id: 't1', author_membership_id: 'bob', data, created_at: id },
]
async function open(canEdit = true) {
  const one = openDescription(on.actor, { taskId: 't1', membershipId: 'me', canEdit })
  opened.push(one)
  await vi.waitFor(() => expect(one.state.get().doc).not.toBeNull())
  return one
}
const docOf = (one: OpenDescription) => one.state.get().doc!
const says = (one: OpenDescription) => plainText(docOf(one))
/** As the editor would: with the binding as the origin. */
function edit(one: OpenDescription) {
  const doc = docOf(one)
  const binding = new LineBinding(textOf(doc))
  const closed = one.bind(binding)
  return {
    binding,
    type: (what: string, at = 0) => doc.transact(() => textOf(doc).insert(at, what), binding),
    remove: (at: number, length: number) => doc.transact(() => textOf(doc).delete(at, length), binding),
    async close() {
      binding.destroy()
      await closed()
    },
  }
}
const sent = async () => (await on.queue()).flat().map(({ data }) => String(data!.data))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const refuseNext = async () => {
  const upload = (await nextUpload(on.db))!
  await setDescriptionsAside(on.db, upload)
  await upload.complete()
  return upload.body
}
const unsent = async () =>
  (await on.db.getAll<{ reason: string; payload: string }>('select reason, payload from unsent_changes')).map(
    ({ reason, payload }) => ({ reason, ...(JSON.parse(payload) as { clientTxId: string; ops: { data: { data: string } }[] }) }),
  )

describe('openDescription', () => {
  it('sends what was typed within half a second as one row', async () => {
    await receive(on.db, [row('r1', rowsOf('Hello')[0]!)])
    const one = await open()
    const { type } = edit(one)
    for (const letter of ['c', 'b', 'a']) type(letter)
    expect(await on.queue()).toEqual([])
    await vi.waitFor(async () => expect(await on.queue()).toHaveLength(1), { timeout: 2000 })
    expect((await on.queue())[0]).toEqual([
      {
        ...{ op: 'PUT', table: 'task_updates', id: expect.any(String) },
        data: { org_id: 'o1', project_id: 'p1', task_id: 't1', author_membership_id: 'me', data: expect.any(String) },
      },
    ])
    const rows = await on.db.getAll<{ data: string }>('select data from task_updates')
    expect(plainText(loadDescription(rows.map(({ data }) => data)))).toBe('abcHello')
  })

  it('shows what arrives, without sending it', async () => {
    const [first, second] = rowsOf('Hello', 'World')
    await receive(on.db, [row('r1', first!)])
    const one = await open()
    edit(one)
    await receive(on.db, [row('r2', second!)])
    await vi.waitFor(() => expect(says(one)).toBe('Hello\nWorld'))
    await one.flush()
    expect(await on.queue()).toEqual([])
  })

  it('goes on in the same document when the server puts one row in place of many', async () => {
    const lines = rowsOf('Hello', 'World')
    await receive(on.db, [row('r1', lines[0]!), row('r2', lines[1]!)])
    const one = await open()
    const doc = docOf(one)
    const { type } = edit(one)
    type('Oh ')
    await one.flush()
    const [mine] = await sent()
    await onServer(on.db, "delete from task_updates where task_id = 't1'")
    const [table, values] = row('all', deviceRow([...lines, mine!]))
    await receive(on.db, [[table, { ...values, author_membership_id: null }]])
    type('My ')
    await one.flush()
    expect(docOf(one)).toBe(doc)
    expect(says(one)).toBe('My Oh Hello\nWorld')
    const rows = await on.db.getAll<{ data: string }>('select data from task_updates')
    expect(plainText(loadDescription(rows.map(({ data }) => data)))).toBe('My Oh Hello\nWorld')
  })

  it('hands every row to the binding, and sends nothing while it waits', async () => {
    const [first, second] = rowsOf('Hello', 'World')
    await receive(on.db, [row('r1', first!)])
    const one = await open()
    const got: string[] = []
    const binding = { waiting: true, receive: (update: Uint8Array) => void got.push(encodeRow(update)) }
    one.bind(binding)
    docOf(one).transact(() => textOf(docOf(one)).insert(0, 'ni'), binding)
    await receive(on.db, [row('r2', second!)])
    await vi.waitFor(() => expect(got).toEqual([second]))
    await one.flush()
    await wait(700)
    expect(await on.queue()).toEqual([])
    binding.waiting = false
    await vi.waitFor(async () => expect(await on.queue()).toHaveLength(1), { timeout: 2000 })
  })

  it('sends the rest when the editor closes, the app is hidden, or somebody asks', async () => {
    const one = await open()
    const { type, close } = edit(one)
    type('a')
    await one.flush()
    expect(await sent()).toHaveLength(1)
    type('b')
    await one.close()
    expect(await sent()).toHaveLength(2)
    type('c') // the page around it can close first
    await close()
    expect(await sent()).toHaveLength(3)
    expect(plainText(loadDescription(await sent()))).toBe('cba')
  })

  it('keeps a new editor bound when an older one closes later', async () => {
    const one = await open()
    const first = one.bind({ waiting: false, receive: () => {} })
    const got: string[] = []
    one.bind({ waiting: false, receive: (update) => void got.push(encodeRow(update)) })
    await first()
    const [line] = rowsOf('Hello')
    await receive(on.db, [row('r1', line!)])
    await vi.waitFor(() => expect(got).toEqual([line]))
  })

  it('never writes when the person may only read, and starts again when they may edit', async () => {
    await receive(on.db, [row('r1', rowsOf('Hello')[0]!)])
    const one = await open(false)
    const first = edit(one)
    first.type('by itself')
    await one.flush()
    await first.close()
    expect(await on.queue()).toEqual([])
    one.setCanEdit(true)
    await vi.waitFor(() => expect(says(one)).toBe('Hello'))
    edit(one).type('Oh ')
    await one.flush()
    const rows = await on.db.getAll<{ data: string }>('select data from task_updates')
    expect(plainText(loadDescription(rows.map(({ data }) => data)))).toBe('Oh Hello')
  })

  it('still sends what was typed before the person lost the right to it', async () => {
    const one = await open()
    const { type } = edit(one)
    type('mine')
    one.setCanEdit(false)
    type('not ')
    await one.flush()
    expect(plainText(loadDescription(await sent()))).toBe('mine')
  })

  it('takes an edit back that is too large, says so, and keeps what was typed before it', async () => {
    const one = await open()
    const { type } = edit(one)
    type('small ')
    type('x'.repeat(MAX_ROW))
    await vi.waitFor(() => expect(one.state.get().problem).toMatch(/too large/), { timeout: 400 })
    expect(says(one)).toBe('small ')
    const rows = await sent()
    expect(rows).toHaveLength(1)
    // The next edit is in the new document, and clears the message.
    edit(one).type('still ')
    await one.flush()
    expect(one.state.get().problem).toBeNull()
    expect(plainText(loadDescription(await sent()))).toBe('still small ')
  })

  it('says when the device cannot save, and tries again', async () => {
    const one = await open()
    const { type } = edit(one)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const full = vi.spyOn(on.db, 'writeTransaction').mockRejectedValue(new Error('disk full'))
    type('kept')
    await one.flush()
    expect(one.state.get().problem).toMatch(/could not be saved/)
    full.mockRestore()
    await vi.waitFor(() => expect(one.state.get().problem).toBeNull(), { timeout: 2000 })
    expect(plainText(loadDescription(await sent()))).toBe('kept')
  })

  it('splits what would be too large together', async () => {
    const one = await open()
    const { type } = edit(one)
    for (let n = 0; n < 4; n += 1) type(String(n).repeat(100_000))
    await one.flush()
    const rows = await sent()
    expect(rows.length).toBeGreaterThan(1)
    for (const data of rows) expect(data.length).toBeLessThanOrEqual(MAX_ROW)
    expect(plainText(loadDescription(rows))).toHaveLength(400_000)
  })

  it('opens although a row cannot be read', async () => {
    await receive(on.db, [row('r1', rowsOf('Hello')[0]!), row('r2', 'AAAA/w==')])
    const one = await open()
    edit(one)
    await receive(on.db, [row('r3', '%%%'), row('r4', rowsOf('More')[0]!)])
    await vi.waitFor(() => expect(says(one)).toContain('More'))
  })
})

describe('after a refused row', () => {
  it('drops the rows queued after it, keeps them, and starts again from the server’s text', async () => {
    await receive(on.db, [row('r1', rowsOf('Hello')[0]!)])
    const one = await open()
    const before = docOf(one)
    const { type } = edit(one)
    type('one ')
    await one.flush()
    type('two ')
    await one.flush()
    type('three ') // not even queued
    const { clientTxId } = await refuseNext()
    expect(await on.queue()).toEqual([])
    await vi.waitFor(() => expect(docOf(one)).not.toBe(before))
    expect(says(one)).toBe('Hello')
    expect(docOf(one).clientID).not.toBe(before.clientID)
    const kept = await unsent()
    expect(kept.map(({ reason, clientTxId: id }) => [reason, id])).toEqual([
      ['earlier_refused', clientTxId],
      ['earlier_refused', clientTxId],
    ])
    edit(one).type('Again ')
    await one.flush()
    expect(await on.queue()).toHaveLength(1)
    expect(says(one)).toBe('Again Hello')
  })

  it('keeps other descriptions and other changes in the queue', async () => {
    await receive(on.db, [task('t2', { assignee_membership_id: 'me' })])
    const one = await open()
    const { type } = edit(one)
    type('a')
    await one.flush()
    await on.db.execute("update tasks set title = 'Other' where id = 't1'")
    const other = openDescription(on.actor, { taskId: 't2', membershipId: 'me', canEdit: true })
    opened.push(other)
    await vi.waitFor(() => expect(other.state.get().doc).not.toBeNull())
    edit(other).type('b')
    await other.flush()
    await refuseNext()
    expect((await on.queue()).flat().map(({ table, id, data }) => (table === 'tasks' ? id : data!.task_id))).toEqual(['t1', 't2'])
  })

  it('also when it was closed, and opened again before the next sync', async () => {
    const one = await open()
    edit(one).type('gone')
    await one.close()
    await refuseNext()
    expect(says(await open())).toBe('')
  })

  it('an edit made in the same moment is kept too', async () => {
    const one = await open()
    const { type, close } = edit(one)
    type('a')
    await one.flush()
    await one.close() // it no longer looks
    type('b')
    await refuseNext()
    await close()
    expect(await on.queue()).toEqual([])
    const [late] = await unsent()
    expect(late!.ops).toHaveLength(1)
    expect(decodeRow(late!.ops[0]!.data.data).length).toBeGreaterThan(0)
  })
})

it('opens when the task arrives', async () => {
  const one = openDescription(on.actor, { taskId: 't9', membershipId: 'me', canEdit: true })
  opened.push(one)
  await wait(50)
  expect(one.state.get().doc).toBeNull()
  await receive(on.db, [task('t9')])
  await vi.waitFor(() => expect(one.state.get().doc).not.toBeNull())
  await onServer(on.db, "delete from tasks where id = 't9'")
  await one.flush()
})
