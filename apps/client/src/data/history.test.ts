import { encodeRow, plainText, textOf } from '@graphbrain/description'
import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { API_URL, AUTH_URL, fakeBackend, grant, memoryLocks, memoryStorage, memoryTokenStore } from '../../test/backend'
import { Api, UnreachableError } from './api'
import { canSeeHistory, loadHistory, loadVersion, purgeHistory } from './history'
import { Session } from './session'

async function setup() {
  const backend = fakeBackend('ann')
  const session = new Session({
    authUrl: AUTH_URL,
    publishableKey: 'key',
    tokens: memoryTokenStore(),
    storage: memoryStorage(),
    fetch: backend.fetch,
    lock: memoryLocks(),
  })
  await session.adopt(grant('ann'))
  return { backend, api: new Api({ apiUrl: API_URL, session, fetch: backend.fetch }) }
}
const task = { orgId: 'o1', taskId: 't1' }

it('lists versions and lost text', async () => {
  const { api, backend } = await setup()
  const list = {
    versions: [{ id: 'v1', at: '2026-12-28T10:00:00Z', authorMembershipIds: ['me'] }],
    lostText: [{ id: 'l1', at: '2026-12-28T10:00:00Z', authorMembershipId: null, text: 'gone', line: null }],
  }
  backend.api = () => ({ status: 200, body: list })
  expect(await loadHistory(api, task)).toEqual(list)
  expect(backend.requests.at(-1)).toMatchObject({ method: 'GET', path: '/orgs/o1/tasks/t1/history' })
})

it('opens a version in a document of its own', async () => {
  const { api, backend } = await setup()
  const written = new Y.Doc()
  textOf(written).insert(0, 'As it was')
  const about = { id: 'v1', at: '2026-12-28T10:00:00Z', authorMembershipIds: ['me'] }
  backend.api = () => ({ status: 200, body: { ...about, data: encodeRow(Y.encodeStateAsUpdate(written)) } })
  const { doc, ...version } = await loadVersion(api, { ...task, versionId: 'v1' })
  expect(version).toEqual(about)
  expect(plainText(doc)).toBe('As it was')
  expect(backend.requests.at(-1)).toMatchObject({ method: 'GET', path: '/orgs/o1/tasks/t1/history/v1' })
})

it('purges, and passes on why something did not work', async () => {
  const { api, backend } = await setup()
  backend.api = () => ({ status: 204 })
  expect(await purgeHistory(api, task)).toBeUndefined()
  expect(backend.requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/orgs/o1/tasks/t1/history' })
  backend.api = () => ({ status: 404, body: { code: 'not_found', message: 'This no longer exists.' } })
  await expect(loadVersion(api, { ...task, versionId: 'v1' })).rejects.toMatchObject({ status: 404 })
  backend.api = () => 'offline'
  await expect(loadHistory(api, task)).rejects.toBeInstanceOf(UnreachableError)
})

it('is not for guests', () => {
  expect((['admin', 'hr', 'finance', 'member', 'guest'] as const).filter(canSeeHistory)).toEqual(['admin', 'hr', 'finance', 'member'])
})
