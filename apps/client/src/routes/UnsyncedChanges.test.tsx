// @vitest-environment jsdom
import { encodeRow, textOf } from '@graphbrain/description'
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { company, person, setOnline, setupApp } from '../../test/app'
import { createDepartment, setTitle } from '../data/actions'
import type { StorageStatus } from '../data/db'
import { syncStateStore } from '../data/status'

type Row = [string, Record<string, string | null>]
const refusal = (id: string, message: string, op: object): Row => [
  'write_rejections',
  { id, user_id: 'ann', message, created_at: `2026-12-0${id}`, payload: JSON.stringify({ ops: [op] }) },
]
const retitle = (title: string) => ({ op: 'PATCH', table: 'memberships', id: 'p1', data: { title } })

async function open(path: string, more: Row[] = [], storageStatus?: StorageStatus) {
  const app = await setupApp({ storageStatus })
  await app.signIn()
  for (const [table, { id }] of more) {
    if (table === 'pending_files') await app.blobs.of('ann').put(id!, new Blob(['x']))
  }
  await app.receive([...company(), person('p1', 'Sunniva Aldergate', 'Engineer'), ...more])
  const page = app.open(`/c/halden-works${path}`)
  await screen.findByRole('navigation', { name: 'Main' })
  const actor = { db: app.db(), userId: 'ann', orgId: 'o1' }
  return { ...app, ...page, actor }
}

const setAside = (db: Awaited<ReturnType<typeof open>>['actor']['db'], title: string) =>
  db.execute("insert into unsent_changes (id, reason, payload, created_at) values ('u1', 'invalid', ?, '2026-12-01')", [
    JSON.stringify({ ops: [retitle(title)] }),
  ])

describe('the page', () => {
  it('shows why a change was refused and what was typed, and dismissing it clears "Needs attention"', async () => {
    const { user, client, db } = await open('/unsynced', [
      refusal('1', 'You are not allowed to do this.', retitle('QA Lead')),
      refusal('2', 'This department is archived.', { op: 'PATCH', table: 'orgs', id: 'o1', data: { name: 'Halden Ltd' } }),
    ])
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'attention', count: 2 }))
    const [first, second] = await screen.findAllByRole('listitem')
    expect(first!.textContent).toContain('Halden Works')
    expect(first!.textContent).toContain('Company name not changed to "Halden Ltd"')
    expect(second!.textContent).toContain('Sunniva Aldergate')
    expect(second!.textContent).toContain('Title not changed to "QA Lead"')
    expect(second!.textContent).toContain('You are not allowed to do this.')

    await user.click(within(first!).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText(/Halden Ltd/)).toBeNull())
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Open person'))
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText(/QA Lead/)).toBeNull())
    await waitFor(() => expect(client.syncState.get().kind).not.toBe('attention'))
    expect(await db().getAll('select id from write_rejections where dismissed_at is null')).toEqual([])
  })

  it('lists what waits, with what was typed', async () => {
    const { actor } = await open('/unsynced')
    expect(await screen.findByText('Everything is uploaded')).toBeTruthy()
    await act(async () => {
      await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })
      await createDepartment(actor, { name: 'Research', parentId: null })
    })
    await screen.findByText('Research')
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Sunniva AldergateTitle changed to "QA Lead"',
      'ResearchDepartment created',
    ])
  })

  it('is reached from the sync status and from Home', async () => {
    const { user, at, actor } = await open('')
    await act(async () => void (await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })))
    await user.click(await screen.findByRole('link', { name: '1 change to upload' }))
    expect(at.path).toBe('/c/halden-works/unsynced')
    await user.click(screen.getByRole('link', { name: 'Home' }))
    act(() => syncStateStore.set({ kind: 'offline', pending: 1 }))
    await user.click(screen.getByRole('button', { name: /^Offline/ }))
    await user.click(await screen.findByRole('button', { name: 'See all unsynced changes' }))
    expect(at.path).toBe('/c/halden-works/unsynced')
  })
})

describe('without a company any more', () => {
  it('still shows what was not accepted, from the start page', async () => {
    const app = await setupApp()
    await app.signIn()
    await app.receive([refusal('1', 'You are not allowed to do this.', retitle('QA Lead'))])
    act(() => app.firstSyncDone())
    const { user, at } = app.open('/')
    await screen.findByRole('heading', { name: 'Create your company' })
    await user.click(await screen.findByRole('link', { name: /1 change is not synced/ }))
    expect(at.path).toBe('/unsynced')
    expect(await screen.findByText('Title not changed to "QA Lead"')).toBeTruthy()
    expect(screen.getByText('You are not allowed to do this.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByText(/Dismissed/, { selector: '.changes li' })).toBeTruthy() // waits for upload
    await user.click(screen.getByRole('link', { name: 'Back' }))
    await screen.findByRole('heading', { name: 'Create your company' })
  })

  it('shows what waits, also before the first sync', async () => {
    const app = await setupApp()
    await app.signIn()
    await app.db().execute("insert into departments (id, org_id, name) values ('d1', 'gone', 'Research')")
    act(() => setOnline(false))
    const { user } = app.open('/')
    await screen.findByRole('heading', { name: 'Connect once to get started' })
    await user.click(await screen.findByRole('link', { name: /1 change is not synced/ }))
    expect(await screen.findByText('Research')).toBeTruthy()
  })

  it('says nothing when there is nothing', async () => {
    const app = await setupApp()
    await app.signIn()
    act(() => app.firstSyncDone())
    app.open('/')
    await screen.findByRole('heading', { name: 'Create your company' })
    expect(screen.queryByRole('link', { name: /not synced/ })).toBeNull()
  })
})

describe('undoing a dismissal', () => {
  it.each(['write_rejections', 'unsent_changes'])('brings back one from %s', async (table) => {
    const { user, db } = await open('/unsynced', table === 'write_rejections' ? [refusal('1', 'No.', retitle('Boss'))] : [])
    if (table === 'unsent_changes') await act(async () => void (await setAside(db(), 'Boss')))
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText(/Boss/)).toBeNull())
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await screen.findByText(/not changed to "Boss"/)).toBeTruthy()
    expect(await db().getAll(`select id from ${table} where dismissed_at is null`)).toHaveLength(1)
  })
})

describe('signing out', () => {
  const dialog = async () => within(await screen.findByRole('dialog', { name: /^Sign out/ }))

  it('lists what would be lost with what was typed, and asks again', async () => {
    const { user, session, actor } = await open('', [refusal('1', 'No.', retitle('On the server'))])
    await act(async () => {
      await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })
      await setAside(actor.db, 'Boss')
    })
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    const question = await dialog()
    expect(await question.findByText(/2 changes only exist on this device/)).toBeTruthy()
    await question.findByText(/Title changed to "QA Lead"/)
    expect(question.getByText(/Title not changed to "Boss"/)).toBeTruthy()
    expect(question.queryByText(/On the server/)).toBeNull() // that one is not lost
    expect(document.activeElement?.textContent).toBe('Cancel')
    expect(session.account?.userId).toBe('ann')
    await user.click(question.getByRole('button', { name: 'Sign out and delete' }))
    await screen.findByRole('heading', { name: 'Sign in to Graphbrain' })
    expect(session.account).toBeNull()
  })

  it('threatens with nothing once the changes have uploaded, and checks again', async () => {
    const { user, session, actor } = await open('')
    const { db } = actor
    await act(async () => void (await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    const question = await dialog()
    await question.findByText(/QA Lead/)
    await act(async () => void (await db.execute('delete from ps_crud where id > 0')))
    expect(await question.findByText(/no changes left/)).toBeTruthy()
    // Saved by another tab, and not on screen here yet.
    const confirm = question.getByRole('button', { name: 'Sign out' })
    await setTitle(actor, { membershipId: 'p1', title: 'Boss' })
    if (confirm.textContent === 'Sign out') act(() => confirm.click())
    expect(await question.findByText(/Boss/)).toBeTruthy()
    expect(session.account?.userId).toBe('ann')
  })

  it('names both what waits and what a damaged database lost', async () => {
    const { user, session, client, storage, actor } = await open('')
    await act(async () => void (await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })))
    storage.setItem('graphbrain.account', JSON.stringify({ ...session.account, queueLost: 'partly' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    const question = await dialog()
    expect(await question.findByText(/QA Lead/)).toBeTruthy()
    expect(question.getByText(/data on this device was damaged/)).toBeTruthy()
    await user.click(question.getByRole('button', { name: 'Cancel' }))
    await act(() => client.dismissRecovery())
    await act(async () => void (await actor.db.execute('delete from ps_crud where id > 0')))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByRole('heading', { name: 'Sign in to Graphbrain' }) // acknowledged, so not asked
  })

  it('shows no data while it is locked', async () => {
    const { client, clock, user, actor, session } = await open('')
    await act(async () => void (await setTitle(actor, { membershipId: 'p1', title: 'QA Lead' })))
    clock.now += 15 * 86_400_000
    await act(() => client.check())
    await screen.findByRole('heading', { name: 'Sign in to continue' })
    await user.click(screen.getByRole('button', { name: /Sign out|Remove the data/ }))
    const question = await dialog()
    expect(question.getByText(/1 change only exists.*Sign in again to see/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('QA Lead')
    expect(session.account?.userId).toBe('ann')
  })
})

describe('storage that may not last', () => {
  it.each([
    ['may_be_cleared', /may delete Graphbrain's data/],
    ['memory_only', /only until you close it/],
  ] as const)('%s has a notice on every page, which stays', async (status, text) => {
    const { user } = await open('', [], status)
    expect(await screen.findByText(text)).toBeTruthy()
    await user.click(screen.getByRole('link', { name: 'People' }))
    await screen.findByRole('grid', { name: 'People' })
    expect(screen.getByText(text).closest('.note')!.querySelector('button')).toBeNull()
  })

  it('has none when the browser agreed', async () => {
    const { client } = await open('')
    await waitFor(() => expect(client.state.get()).toMatchObject({ storage: 'persistent' }))
    expect(screen.queryByText(/Your browser/)).toBeNull()
  })
})

describe('files of tasks', () => {
  const file = (id: string, name: string, error: string | null = null): Row => [
    'pending_files',
    { id, name, error, created_at: '2026-12-01' },
  ]

  it('lists what waits and what was refused, by name', async () => {
    const { user, client, db } = await open('/unsynced', [
      file('f1', 'plan.pdf'),
      file('f2', 'photo.jpg', 'It is larger than the server takes.'),
    ])
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'attention', count: 1 }))
    await screen.findByText('plan.pdf')
    const [refused, waits] = screen.getAllByRole('listitem')
    for (const said of ['photo.jpg', 'File not attached', 'It is larger than the server takes.']) {
      expect(refused!.textContent).toContain(said)
    }
    for (const said of ['plan.pdf', 'File to upload']) expect(waits!.textContent).toContain(said)

    await user.click(within(refused!).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('photo.jpg')).toBeNull())
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('photo.jpg')
    expect(await db().getAll('select id from pending_files where dismissed_at is null')).toHaveLength(2)
  })

  it('shows a file once when its row was refused too, and dismisses both', async () => {
    const put = { op: 'PUT', table: 'attachments', id: 'f1', data: { name: 'plan.pdf' } }
    const { user, client, db } = await open('/unsynced', [
      refusal('1', 'This no longer exists.', put),
      file('f1', 'plan.pdf', 'The task does not take it.'),
      ['write_rejections', { id: '2', user_id: 'ann', message: 'No.', created_at: '2026-12-02', payload: 'cut off' }],
    ])
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'attention', count: 2 }))
    await screen.findByText('plan.pdf')
    const [item, ...more] = screen.getAllByRole('listitem').filter((one) => one.textContent!.includes('plan.pdf'))
    expect(more).toEqual([])
    expect(item!.textContent!.split('File not attached')).toHaveLength(2)
    expect(item!.textContent).toContain('This no longer exists.')
    await user.click(within(item!).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('plan.pdf')).toBeNull())
    expect(await db().getAll('select id from pending_files where dismissed_at is null')).toEqual([])
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'attention', count: 1 }))
  })

  it('names a file whose row waits, once, and one that is removed', async () => {
    const { db } = await open('/unsynced', [
      ['attachments', { id: 'f3', name: 'old.txt' }],
      file('f1', 'plan.pdf'),
    ])
    await act(async () => {
      await db().execute("insert into attachments (id, name) values ('f1', 'plan.pdf')")
      await db().execute("delete from attachments where id = 'f3'")
    })
    await screen.findByText('File removed')
    const items = screen.getAllByRole('listitem').map((item) => item.textContent)
    expect(items).toEqual(['plan.pdfFile attached', 'old.txtFile removed'])
  })

  it('are in the question before signing out', async () => {
    const { user } = await open('', [file('f1', 'plan.pdf'), file('f2', 'photo.jpg', 'No.')])
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    const dialog = await screen.findByRole('dialog', { name: 'Sign out and lose changes?' })
    expect(dialog.textContent).toContain('2 changes only exist on this device.')
    for (const name of ['plan.pdf', 'photo.jpg']) expect(await within(dialog).findByText(name)).toBeTruthy()
  })
})

describe('projects', () => {
  const inProject: Row[] = [
    ['projects', { id: 'w', org_id: 'o1', name: 'Website', key: 'WEB' }],
    ['tasks', { id: 't1', org_id: 'o1', project_id: 'w', title: 'Fix login' }],
  ]
  const rejected = (id: string, code: string, op: object, tx = id): Row => [
    'write_rejections',
    {
      ...{ id, user_id: 'ann', client_tx_id: tx, reason_code: code, message: 'As the server says it.' },
      ...{ created_at: `2026-12-0${id}`, payload: JSON.stringify({ clientTxId: tx, ops: [op] }) },
    },
  ]
  /** A line, and a second one written right after it by the same person. */
  function lines(...all: string[]) {
    const doc = new Y.Doc()
    return all.map((line, n) => {
      const before = Y.encodeStateVector(doc)
      doc.transact(() => {
        textOf(doc).insert(textOf(doc).length, line)
        textOf(doc).insertEmbed(textOf(doc).length, { l: `${line}-${n}` })
      })
      return encodeRow(Y.encodeStateAsUpdate(doc, before))
    })
  }
  const update = (id: string, data: string) => ({ op: 'PUT', table: 'task_updates', id, data: { task_id: 't1', data } })

  it('shows a refused comment with its text, says why, and copies it', async () => {
    const comment = { op: 'PUT', table: 'comments', id: 'c1', data: { task_id: 't1', body: 'First line\nSecond' } }
    const { user } = await open('/unsynced', [...inProject, rejected('1', 'project_archived', comment)])
    const item = await screen.findByRole('listitem')
    await waitFor(() => expect(item.textContent).toContain('Fix login'))
    for (const said of ['Comment not added', 'First line\nSecond', 'The project is archived.']) {
      expect(item.textContent).toContain(said)
    }
    await user.click(within(item).getByRole('button', { name: 'Copy text' }))
    expect(await navigator.clipboard.readText()).toBe('First line\nSecond')
  })

  it('has no copy button where nothing was typed', async () => {
    const bin = { op: 'PATCH', table: 'tasks', id: 't1', data: { deleted_at: '2026-12-01' } }
    await open('/unsynced', [...inProject, rejected('1', 'forbidden', bin)])
    await screen.findByText('Not moved to the bin')
    expect(screen.queryByRole('button', { name: 'Copy text' })).toBeNull()
  })

  it('shows refused text of a description as one, with what was typed after it, and dismisses both', async () => {
    const [mine, later] = lines('Typed offline', 'and then more')
    const { user, client, db } = await open('/unsynced', [
      ...inProject,
      ['task_updates', { id: 'u0', task_id: 't1', data: lines('On the server')[0]! }],
      rejected('1', 'forbidden', update('u1', mine!), 'tx1'),
      [
        'unsent_changes',
        {
          ...{ id: 'x', reason: 'earlier_refused', created_at: '2026-12-02' },
          payload: JSON.stringify({ clientTxId: 'tx1', ops: [update('u2', later!)] }),
        },
      ],
    ])
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'attention', count: 1 }))
    const item = await screen.findByRole('listitem')
    expect(item.textContent).toContain('Description not changed')
    expect(item.textContent).toContain('It may have been given to somebody else.')
    await waitFor(() => expect(within(item).getByLabelText('Your text').textContent).toBe('Typed offline\nand then more'))
    await user.click(within(item).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('Description not changed')).toBeNull())
    expect(await db().getAll('select id from unsent_changes where dismissed_at is null')).toEqual([])
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Description not changed')
  })

  it('counts the rows of a description that wait as one change', async () => {
    const { db, client } = await open('/unsynced', inProject)
    await act(async () => {
      for (const id of ['u1', 'u2', 'u3']) {
        await db().execute("insert into task_updates (id, task_id, data) values (?, 't1', 'AAA=')", [id])
      }
    })
    await screen.findByText('Description changed')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    await waitFor(() => expect(client.syncState.get()).toEqual({ kind: 'offline', pending: 1 }))
  })
})
