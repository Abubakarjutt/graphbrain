import { describe, expect, it } from 'vitest'
import { positionBetween, positionSchema } from './index'

const ascending = (keys: string[]) => keys.every((key, i) => i === 0 || keys[i - 1]! < key)

describe('positionBetween', () => {
  it('starts somewhere in the middle', () => {
    const first = positionBetween(null, null)
    expect(positionBetween(null, first) < first).toBe(true)
    expect(positionBetween(first, null) > first).toBe(true)
  })

  it('stays ordered through 1,000 inserts at the front, with short keys', () => {
    const keys = [positionBetween(null, null)]
    for (let i = 0; i < 1000; i += 1) keys.unshift(positionBetween(null, keys[0]!))
    expect(ascending(keys)).toBe(true)
    expect(keys[0]!.length).toBeLessThan(40)
  })

  it('stays ordered through 1,000 inserts at the end, with short keys', () => {
    const keys = [positionBetween(null, null)]
    for (let i = 0; i < 1000; i += 1) keys.push(positionBetween(keys.at(-1)!, null))
    expect(ascending(keys)).toBe(true)
    expect(keys.at(-1)!.length).toBeLessThan(40)
  })

  it.each(['below', 'above'])('stays ordered through 1,000 inserts into one gap, %s', (side) => {
    let low = positionBetween(null, null)
    let high = positionBetween(low, null)
    const lows = [low]
    const highs = [high]
    for (let i = 0; i < 1000; i += 1) {
      const key = positionBetween(low, high)
      if (side === 'below') highs.unshift((high = key))
      else lows.push((low = key))
    }
    expect(ascending([...lows, ...highs])).toBe(true)
    for (const key of [...lows, ...highs]) expect(positionSchema.safeParse(key).success).toBe(true)
  })

  it('stays ordered through inserts at random places', () => {
    const keys: string[] = []
    let seed = 1
    for (let i = 0; i < 3000; i += 1) {
      seed = (seed * 48271) % 2147483647
      const at = seed % (keys.length + 1)
      keys.splice(at, 0, positionBetween(keys[at - 1] ?? null, keys[at] ?? null))
    }
    expect(ascending(keys)).toBe(true)
  })

  // Two devices offline can give two tasks the same position.
  it('goes after a position that both neighbours share', () => {
    const x = positionBetween(null, null)
    const after = positionBetween(x, x)
    expect(after > x).toBe(true)
    expect(after < positionBetween(x, null)).toBe(true)
  })
})

describe('positionSchema', () => {
  it.each(['1', 'V', 'zz', '0z', '00A1', 'a'.repeat(512)])('accepts %j', (key) => {
    expect(positionSchema.parse(key)).toBe(key)
  })

  it.each(['', '0', 'V0', 'a-b', 'a b', 'é', 'V\n', 'a'.repeat(513)])('refuses %j', (key) => {
    expect(positionSchema.safeParse(key).success).toBe(false)
  })
})
