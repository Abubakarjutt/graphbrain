import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError, UnreachableError } from './api'
import { Photos } from './photos'
import type { Session } from './session'

let sent: { method: string; url: string; token: string | null }[]
let answer: () => Promise<Response>
let photos: Photos

beforeEach(() => {
  sent = []
  answer = async () => new Response(new Blob(['x'], { type: 'image/jpeg' }))
  photos = new Photos({
    supabaseUrl: 'http://auth.test',
    publishableKey: 'key',
    session: { account: { userId: 'ann' }, accessToken: async () => 'token' } as unknown as Session,
    fetch: (async (url, init) => {
      sent.push({ method: init!.method!, url: String(url), token: new Headers(init!.headers).get('authorization') })
      return answer()
    }) as typeof fetch,
  })
})

it('uploads into the own folder, to a new name each time', async () => {
  const photo = new Blob(['x'], { type: 'image/jpeg' })
  const [one, two] = [await photos.upload(photo), await photos.upload(photo)]
  expect(one).toMatch(/^ann\/[0-9a-f-]{36}\.jpg$/)
  expect(two).not.toBe(one)
  expect(sent[0]).toEqual({
    method: 'POST',
    url: `http://auth.test/storage/v1/object/avatars/${one}`,
    token: 'Bearer token',
  })
  expect(photos.url(one)).toMatch(/^blob:/)
})

it('says when an upload is refused or there is no connection', async () => {
  answer = async () => new Response('{}', { status: 400 })
  await expect(photos.upload(new Blob())).rejects.toThrow(ApiError)
  answer = () => Promise.reject(new TypeError('Failed to fetch'))
  await expect(photos.upload(new Blob())).rejects.toThrow(UnreachableError)
})

it('loads each photo once, and again only after a lost connection', async () => {
  answer = () => Promise.reject(new TypeError('Failed to fetch'))
  photos.want('bob/1.jpg')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  answer = async () => new Response(new Blob(['x']))
  await vi.waitFor(() => {
    photos.want('bob/1.jpg')
    expect(photos.url('bob/1.jpg')).toBeTruthy()
  })
  expect(sent).toHaveLength(2)
  photos.want('bob/1.jpg')
  expect(sent).toHaveLength(2)
})

it.each([
  [404, 1],
  [400, 1],
  [429, 2],
  [500, 2],
])('after status %i it is asked for %i times', async (status, times) => {
  vi.useFakeTimers()
  try {
    answer = async () => new Response('{}', { status })
    photos.want('bob/1.jpg')
    await vi.advanceTimersByTimeAsync(10)
    answer = async () => new Response(new Blob(['x']))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toHaveLength(times)
  } finally {
    vi.useRealTimers()
  }
  if (times === 2) await vi.waitFor(() => expect(photos.url('bob/1.jpg')).toBeTruthy())
})

it('forgets everything at sign-out, also what was still loading', async () => {
  let finish = (_: Response) => {}
  answer = () => new Promise((resolve) => (finish = resolve))
  photos.want('bob/1.jpg')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  photos.clear()
  finish(new Response(new Blob(['x'])))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(photos.url('bob/1.jpg')).toBeUndefined()
})
