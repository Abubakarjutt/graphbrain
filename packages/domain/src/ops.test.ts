import { expect, test } from 'vitest'
import { CLIENT_SCHEMA } from './index'

test('the client schema version starts at 1', () => {
  expect(CLIENT_SCHEMA).toBe(2)
})
