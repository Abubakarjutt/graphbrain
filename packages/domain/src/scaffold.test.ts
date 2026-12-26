import { expect, test } from 'vitest'

test('the domain package runs its tests', async () => {
  await expect(import('./index')).resolves.toBeDefined()
})
