import { CLIENT_SCHEMA } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  API_URL,
  AUTH_URL,
  fakeBackend,
  grant,
  memoryLocks,
  memoryStorage,
  memoryTokenStore,
} from '../../test/backend'
import { addDepartment, device, queued } from '../../test/db'
import { Connector } from './connector'
import { Session, SignInNeededError } from './session'

async function setup() {
  const backend = fakeBackend('ann')
  const lock = memoryLocks()
  const waits: number[] = []
  const session = new Session({
    authUrl: AUTH_URL,
    publishableKey: 'key',
    tokens: memoryTokenStore(),
    storage: memoryStorage(),
    fetch: backend.fetch,
    lock,
  })
  await session.adopt(grant('ann'))
  const connector = () =>
    new Connector({
      userId: 'ann',
      apiUrl: API_URL,
      session,
      fetch: backend.fetch,
      lock,
      wait: async (ms) => void waits.push(ms),
      random: () => 1,
    })
  const disk = await device()
  return { backend, session, connector, disk, db: disk.open(), waits }
}

/** What the SDK does: upload until the queue is empty, and stop at an error. */
async function uploadAll(connector: Connector, database: CommonPowerSyncDatabase) {
  while ((await queued(database)).length > 0) await connector.upload({ database })
}

afterEach(() => vi.restoreAllMocks())

describe('Connector.upload', () => {
  it.each([{ applied: true }, { applied: false, code: 'forbidden' }])(
    'completes a transaction answered with 200 %o',
    async (body) => {
      const { backend, connector, db } = await setup()
      await addDepartment(db, 'a')
      await addDepartment(db, 'b')
      backend.answers = [{ status: 200, body }]
      await connector().upload({ database: db })
      expect(await queued(db)).toEqual(['b'])
      expect(backend.uploads[0]).toMatchObject({
        schema: String(CLIENT_SCHEMA),
        tx: { ops: [{ op: 'PUT', table: 'departments', id: 'a', data: { name: 'Design' } }] },
      })
    },
  )

  it.each([
    { status: 200, body: { applied: false, code: 'forbidden' } },
    { status: 400, body: {} },
  ])('does not send text that builds on a refused description row: %o', async (answer) => {
    const { backend, connector, db } = await setup()
    const row = (id: string, task: string) =>
      db.execute('insert into task_updates (id, task_id, data) values (?, ?, ?)', [id, task, id])
    await row('a1', 'a')
    await addDepartment(db, 'other')
    await row('a2', 'a')
    await row('b1', 'b')
    backend.answers = [answer]
    await connector().upload({ database: db })
    expect(await queued(db)).toEqual(['other', 'b1'])
    expect(await db.getAll('select id from refused_rows order by id')).toEqual([{ id: 'a1' }, { id: 'a2' }])
  })

  it('keeps the transaction when a 200 did not come from the server, such as a Wi-Fi login page', async () => {
    const { backend, connector, db } = await setup()
    await addDepartment(db, 'a')
    backend.answers = [{ status: 200, body: '<html>Welcome to the hotel</html>' }]
    await expect(connector().upload({ database: db })).rejects.toThrow()
    expect(await queued(db)).toEqual(['a'])
  })

  it.each([
    'offline' as const,
    { status: 500 },
    { status: 503 },
    { status: 429 },
    { status: 404 },
  ])('keeps the transaction on %o and sends it again with the same id', async (answer) => {
    const { backend, connector, db } = await setup()
    await addDepartment(db, 'a')
    backend.answers = [answer]
    const one = connector()
    await expect(one.upload({ database: db })).rejects.toThrow()
    expect(await queued(db)).toEqual(['a'])
    await one.upload({ database: db })
    expect(await queued(db)).toEqual([])
    expect(backend.uploads[1]!.tx).toEqual(backend.uploads[0]!.tx)
  })

  it('waits longer after each failure, obeys Retry-After, and starts over after a success', async () => {
    const { backend, connector, db, waits } = await setup()
    await addDepartment(db, 'a')
    await addDepartment(db, 'b')
    backend.answers = [
      { status: 503 },
      { status: 503 },
      { status: 503 },
      { status: 429, headers: { 'retry-after': '40' } },
    ]
    const one = connector()
    for (let i = 0; i < 4; i += 1) await one.upload({ database: db }).catch(() => {})
    await uploadAll(one, db)
    const [first, second, third, asked, ...rest] = waits
    expect(second!).toBeGreaterThan(first! * 1.5)
    expect(third!).toBeGreaterThan(second! * 1.5)
    expect(asked!).toBeGreaterThan(39_000)
    expect(rest).toEqual([])
  })

  it('refreshes once on 401 and carries on', async () => {
    const { backend, connector, db } = await setup()
    await addDepartment(db, 'a')
    backend.answers = [{ status: 401 }]
    await connector().upload({ database: db })
    expect(await queued(db)).toEqual([])
    expect(backend.uploads[1]!.token).not.toBe(backend.uploads[0]!.token)
  })

  it('asks for sign-in after a second 401, keeps the queue and stops sending', async () => {
    const { backend, connector, db, session } = await setup()
    await addDepartment(db, 'a')
    backend.answers = [{ status: 401 }, { status: 401 }]
    const one = connector()
    await expect(one.upload({ database: db })).rejects.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(true)
    expect(backend.calls.filter((call) => call.startsWith('/auth'))).toHaveLength(1)
    await expect(one.upload({ database: db })).rejects.toBeInstanceOf(SignInNeededError)
    expect(backend.uploads).toHaveLength(2)
    expect(await queued(db)).toEqual(['a'])

    await session.adopt(grant('ann'))
    await one.upload({ database: db })
    expect(await queued(db)).toEqual([])
    expect(backend.uploads[2]!.tx).toEqual(backend.uploads[0]!.tx)
  })

  it('reports "update required" on 426, keeps the queue and stops sending', async () => {
    const { backend, connector, db } = await setup()
    await addDepartment(db, 'a')
    backend.answers = [{ status: 426 }]
    const one = connector()
    const told = vi.fn()
    one.subscribe(told)
    await expect(one.upload({ database: db })).rejects.toThrow()
    await expect(one.upload({ database: db })).rejects.toThrow()
    expect(one.updateRequired).toBe(true)
    expect(told).toHaveBeenCalledTimes(1)
    expect(backend.uploads).toHaveLength(1)
    expect(await queued(db)).toEqual(['a'])
  })

  it.each([
    [400, 'invalid'],
    [413, 'too_large'],
  ])('sets a transaction refused with %i aside and sends the next', async (status, reason) => {
    const { backend, connector, db } = await setup()
    await addDepartment(db, 'a', 'Typed by hand')
    await addDepartment(db, 'b')
    backend.answers = [{ status }]
    await uploadAll(connector(), db)
    expect(backend.uploads.map(({ tx }) => tx.ops[0]!.id)).toEqual(['a', 'b'])
    const kept = await db.getAll<{ reason: string; payload: string }>('select * from unsent_changes')
    expect(kept).toHaveLength(1)
    expect(kept[0]!.reason).toBe(reason)
    expect(kept[0]!.payload).toContain('Typed by hand')
  })

  it('sets a transaction over the limits aside without sending it', async () => {
    const { backend, connector, db } = await setup()
    // Not through writeChanges, which refuses this.
    await db.writeTransaction(async (tx) => {
      for (let i = 0; i < 501; i += 1) {
        await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [`${i}`, 'o', 'n'])
      }
    })
    await connector().upload({ database: db })
    expect(backend.uploads).toEqual([])
    expect(await queued(db)).toEqual([])
    expect(await db.getAll('select reason from unsent_changes')).toEqual([{ reason: 'too_large' }])
  })

  it('uploads each transaction once from two tabs', async () => {
    const { backend, connector, db, disk } = await setup()
    await db.init()
    const otherTab = disk.open()
    for (const id of ['a', 'b']) await addDepartment(db, id)
    for (const id of ['c', 'd']) await addDepartment(otherTab, id)
    await Promise.all([uploadAll(connector(), db), uploadAll(connector(), otherTab)])
    expect(backend.uploads.map(({ tx }) => tx.ops[0]!.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(new Set(backend.uploads.map(({ tx }) => tx.clientTxId)).size).toBe(4)
    expect(await queued(otherTab)).toEqual([])
  })

  it('never uploads one account’s changes as another', async () => {
    const { backend, connector, db, session } = await setup()
    await addDepartment(db, 'a')
    const annsTab = connector()
    await session.clear() // in another tab, where Bob then signs in
    await session.adopt(grant('bob'))
    await expect(annsTab.upload({ database: db })).rejects.toBeInstanceOf(SignInNeededError)
    expect(backend.uploads).toEqual([])
    expect(session.signInNeeded).toBe(false)
  })
})

describe('Connector as the authenticator', () => {
  it('returns the token, and a new one after the sync service refused it', async () => {
    const { connector } = await setup()
    const one = connector()
    const first = await one.resolveCredentials()
    expect(await one.resolveCredentials()).toBe(first)
    one.invalidateCredentials()
    const second = await one.resolveCredentials()
    expect(second).not.toBe(first)
    expect(await one.resolveCredentials()).toBe(second)
  })
})

describe('a sign-in while an upload is refused', () => {
  it('is kept, and used for the next attempt', async () => {
    const { backend, session, connector, db } = await setup()
    await addDepartment(db, 'a')
    const fresh = grant('ann')
    backend.answers = [{ status: 401 }, { status: 401 }]
    const send = backend.fetch
    let sent = 0
    backend.fetch = async (input, init) => {
      const res = await send(input, init)
      if (String(input).endsWith('/sync/transactions') && (sent += 1) === 2) await session.adopt(fresh)
      return res
    }
    const one = connector()
    await expect(one.upload({ database: db })).rejects.not.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(false)
    await one.upload({ database: db })
    expect(backend.uploads.at(-1)!.token).toBe(fresh.access_token)
    expect(await queued(db)).toEqual([])
  })
})
