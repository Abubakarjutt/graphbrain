import { decodeRow, deviceRow, encodeRow, loadDescription, plainText, textOf } from '@graphbrain/description'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { onServer, projectDevice, receive, saved, task, type ProjectDevice } from '../../test/projects'
import { LineBinding } from '../editor/binding'
import { MAX_ROW, openDescription, type OpenDescription } from './description'
import { archiveProject } from './projects'
import { clearForSignOut, nextUpload, setDescriptionsAside } from './queue'
import { binTask, updateTask } from './tasks'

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
/** The binding of an editor in which something is being composed. */
const waitingFor = (one: OpenDescription) => ({ waiting: true, receive: (_: Uint8Array) => {}, text: textOf(docOf(one)) })
const insert = (one: OpenDescription, what: string, origin: unknown) =>
  docOf(one).transact(() => textOf(docOf(one)).insert(0, what), origin)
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
    const binding = { ...waitingFor(one), receive: (update: Uint8Array) => void got.push(encodeRow(update)) }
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
    const first = one.bind({ ...waitingFor(one), waiting: false })
    const got: string[] = []
    one.bind({ ...waitingFor(one), waiting: false, receive: (update) => void got.push(encodeRow(update)) })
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

  it('says so when text typed after a too large edit goes with it', async () => {
    const one = await open()
    const binding = waitingFor(one)
    one.bind(binding)
    insert(one, 'y'.repeat(MAX_ROW), binding)
    insert(one, 'after ', binding)
    binding.waiting = false
    await vi.waitFor(() => expect(one.state.get().problem).toMatch(/too large.*typed after it/), { timeout: 2000 })
    expect(says(one)).toBe('')
  })

  it('starts again when the right to edit comes back while something is composed', async () => {
    const one = await open()
    const before = docOf(one)
    const binding = waitingFor(one)
    one.bind(binding)
    one.setCanEdit(false)
    insert(one, 'x', binding)
    one.setCanEdit(true)
    insert(one, 'y', binding)
    await wait(700)
    expect(docOf(one)).toBe(before)
    binding.waiting = false
    await vi.waitFor(() => expect(docOf(one)).not.toBe(before), { timeout: 2000 })
    expect(one.state.get().problem).toMatch(/could not be kept/)
    edit(one).type('later')
    await one.flush()
    expect(plainText(loadDescription(await sent()))).toBe('later')
    expect(one.state.get().problem).toBeNull()
  })

  it.each(['the right to edit came back', 'a too large edit'])('tries again when it cannot be read after %s', async (what) => {
    const one = await open()
    const before = docOf(one)
    const { type } = edit(one)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = vi.spyOn(on.db, 'getAll').mockRejectedValue(new Error('busy'))
    if (what === 'a too large edit') type('x'.repeat(MAX_ROW))
    else {
      one.setCanEdit(false)
      type('x')
      one.setCanEdit(true)
    }
    await wait(100)
    expect(docOf(one)).toBe(before)
    broken.mockRestore()
    await vi.waitFor(() => expect(docOf(one)).not.toBe(before), { timeout: 2000 })
    expect(says(one)).toBe('')
    if (what === 'a too large edit') expect(one.state.get().problem).toMatch(/too large/)
    edit(one).type('later')
    await one.flush()
    expect(plainText(loadDescription(await sent()))).toBe('later')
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

  it('can be done twice, and leaves alone what was typed since', async () => {
    const one = await open()
    const before = docOf(one)
    edit(one).type('refused')
    await one.flush()
    const upload = (await nextUpload(on.db))!
    await setDescriptionsAside(on.db, upload)
    await vi.waitFor(() => expect(docOf(one)).not.toBe(before))
    edit(one).type('good')
    await one.flush()
    await setDescriptionsAside(on.db, upload)
    await upload.complete()
    expect(plainText(loadDescription(await sent()))).toBe('good')
    expect(await unsent()).toEqual([])
  })

  it('an editor of the text before it does not get the rows of the new one', async () => {
    const one = await open()
    const old = waitingFor(one)
    const before = docOf(one)
    edit(one).type('refused')
    await one.flush()
    await refuseNext()
    await vi.waitFor(() => expect(docOf(one)).not.toBe(before))
    const got = vi.fn()
    const closed = one.bind({ ...old, waiting: false, receive: got })
    await receive(on.db, [row('r1', rowsOf('Hello')[0]!)])
    await vi.waitFor(() => expect(says(one)).toBe('Hello'))
    expect(got).not.toHaveBeenCalled()
    await closed()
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

describe('text typed just before something else', () => {
  it.each([
    ['the task goes to the bin', () => binTask(on.actor, { id: 't1' })],
    ['the task goes to somebody else', () => updateTask(on.actor, { id: 't1', assigneeId: 'bob' })],
    ['the project is archived', () => archiveProject(on.actor, { id: 'p1' })],
  ])('is sent first: %s', async (_, act) => {
    on = await projectDevice({ manages: 1, on: 'manager' })
    await receive(on.db, [task('t1')])
    const one = await open()
    edit(one).type('hi')
    saved(await act())
    expect((await on.queue()).map(([op]) => op!.table)).toEqual(['task_updates', expect.not.stringMatching('task_updates')])
  })

  it('is sent first also when the composition has only just ended', async () => {
    on = await projectDevice({ manages: 1, on: 'manager' })
    await receive(on.db, [task('t1')])
    const one = await open()
    const binding = waitingFor(one)
    one.bind(binding)
    insert(one, 'hi', binding)
    setTimeout(() => (binding.waiting = false), 60)
    saved(await binTask(on.actor, { id: 't1' }))
    expect((await on.queue()).map(([op]) => op!.table)).toEqual(['task_updates', 'tasks'])
  })

  it('is sent before two actions, which stay in their order', async () => {
    on = await projectDevice({ manages: 1, on: 'manager' })
    await receive(on.db, [task('t1')])
    const one = await open()
    const binding = waitingFor(one)
    one.bind(binding)
    insert(one, 'hi', binding)
    setTimeout(() => (binding.waiting = false), 45)
    const first = updateTask(on.actor, { id: 't1', title: 'First' })
    await wait(10)
    const second = updateTask(on.actor, { id: 't1', title: 'Second' })
    saved(await first)
    saved(await second)
    expect((await on.queue()).flat().map(({ table, data }) => (table === 'tasks' ? data!.title : table))).toEqual([
      'task_updates',
      'First',
      'Second',
    ])
  })

  it('counts at a sign-out after the description was closed, until it is saved', async () => {
    const one = await open()
    const binding = waitingFor(one)
    const closed = one.bind(binding)
    insert(one, 'composing', binding)
    await one.close()
    expect(await clearForSignOut(on.db, false, 's')).toEqual({ cleared: false, pending: 1 })
    await closed()
    expect(plainText(loadDescription(await sent()))).toBe('composing')
    await on.uploaded()
    expect(await clearForSignOut(on.db, false, 's')).toEqual({ cleared: true, pending: 0 })
  })

  it('counts when somebody signs out, also while it cannot be saved yet', async () => {
    const one = await open()
    edit(one).type('typed just now')
    expect(await clearForSignOut(on.db, false, 's')).toEqual({ cleared: false, pending: 1 })
    expect(await sent()).toHaveLength(1)
    await on.uploaded()
    const binding = waitingFor(one)
    one.bind(binding)
    insert(one, 'composing', binding)
    expect(await clearForSignOut(on.db, false, 's')).toEqual({ cleared: false, pending: 1 })
    expect(await clearForSignOut(on.db, true, 's')).toMatchObject({ cleared: true })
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
