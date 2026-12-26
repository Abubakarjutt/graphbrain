import { expect, it } from 'vitest'
import {
  API_URL,
  AUTH_URL,
  fakeBackend,
  grant,
  memoryLocks,
  memoryStorage,
  memoryTokenStore,
} from '../../test/backend'
import { Api, ApiError, UnreachableError } from './api'
import { Session, SignInNeededError } from './session'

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
  return { backend, session, api: new Api({ apiUrl: API_URL, session, fetch: backend.fetch }) }
}

it('sends the token and returns the answer', async () => {
  const { api, backend, session } = await setup()
  await session.adopt(grant('ann'))
  backend.api = () => ({ status: 201, body: { orgId: 'o' } })
  expect(await api.request('POST', '/orgs', { id: 'o' })).toEqual({ orgId: 'o' })
  expect(backend.requests).toEqual([
    { method: 'POST', path: '/orgs', token: await session.accessToken('ann'), body: { id: 'o' } },
  ])
  backend.api = () => ({ status: 204 })
  expect(await api.request('DELETE', '/x')).toBeNull()
})

it('refreshes once when the token is refused, and then asks for sign-in', async () => {
  const { api, backend, session } = await setup()
  await session.adopt(grant('ann'))
  let refusals = 1
  backend.api = () => (refusals-- > 0 ? { status: 401 } : { status: 200, body: {} })
  await expect(api.request('POST', '/orgs', {})).resolves.toEqual({})
  expect(session.signInNeeded).toBe(false)
  refusals = 2
  await expect(api.request('POST', '/orgs', {})).rejects.toBeInstanceOf(SignInNeededError)
  expect(session.signInNeeded).toBe(true)
})

it('tells a refusal from a server that cannot be reached', async () => {
  const { api, backend, session } = await setup()
  await session.adopt(grant('ann'))
  backend.api = () => ({ status: 409, body: { code: 'slug_taken', message: 'This address is taken.' } })
  const refused = await api.request('POST', '/orgs', {}).catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(ApiError)
  expect(refused).toMatchObject({ status: 409, code: 'slug_taken', message: 'This address is taken.' })
  backend.api = () => 'offline'
  await expect(api.request('POST', '/orgs', {})).rejects.toBeInstanceOf(UnreachableError)
  backend.api = () => ({ status: 200, body: '<html>Wi-Fi login</html>' })
  await expect(api.request('GET', '/x')).rejects.toBeInstanceOf(UnreachableError)
})

it('needs no sign-in for what is public', async () => {
  const { api, backend } = await setup()
  backend.api = () => ({ status: 200, body: { state: 'pending' } })
  expect(await api.requestPublic('/invitations/t')).toEqual({ state: 'pending' })
  expect(backend.requests[0]!.token).toBeNull()
})
