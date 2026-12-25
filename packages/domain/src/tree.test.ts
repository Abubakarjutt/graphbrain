import { describe, expect, it } from 'vitest'
import { depthAfterMove, MAX_DEPARTMENT_DEPTH, wouldCreateCycle } from './index'

/** tree({ a: null, b: 'a' }) reads as "a is a root, b is under a". */
const tree = (parents: Record<string, string | null>) => new Map(Object.entries(parents))

// a > b > c > d is four levels; x > y > z is a separate three-level subtree.
const org = tree({ a: null, b: 'a', c: 'b', d: 'c', x: null, y: 'x', z: 'y' })

describe('wouldCreateCycle', () => {
  it('rejects a node as its own parent', () => {
    expect(wouldCreateCycle(org, 'a', 'a')).toBe(true)
  })

  it('rejects moving a node under its child or grandchild', () => {
    expect(wouldCreateCycle(org, 'a', 'b')).toBe(true)
    expect(wouldCreateCycle(org, 'a', 'c')).toBe(true)
  })

  it('allows moving to the root', () => {
    expect(wouldCreateCycle(org, 'c', null)).toBe(false)
  })

  it('allows moving under an unrelated node or an ancestor', () => {
    expect(wouldCreateCycle(org, 'x', 'd')).toBe(false)
    expect(wouldCreateCycle(org, 'd', 'a')).toBe(false)
  })

  it('allows a new node that is not in the map yet', () => {
    expect(wouldCreateCycle(org, 'new', 'd')).toBe(false)
  })
})

describe('depthAfterMove', () => {
  it('counts a root as level 1', () => {
    expect(depthAfterMove(org, 'd', null)).toBe(1)
    expect(depthAfterMove(org, 'new', null)).toBe(1)
  })

  it('returns the deepest level of the moved subtree', () => {
    expect(depthAfterMove(org, 'x', null)).toBe(3)
    expect(depthAfterMove(org, 'x', 'd')).toBe(7)
    expect(depthAfterMove(org, 'x', 'd')).toBeGreaterThan(MAX_DEPARTMENT_DEPTH)
    expect(depthAfterMove(org, 'x', 'c')).toBe(MAX_DEPARTMENT_DEPTH)
  })

  it('follows the deepest branch', () => {
    const branched = tree({ r: null, p: null, short: 'p', long: 'p', leaf: 'long' })
    expect(depthAfterMove(branched, 'p', 'r')).toBe(4)
  })
})

describe('input that already contains a cycle', () => {
  // p and q are each other's parent; s hangs off itself; k is under p.
  const bad = tree({ p: 'q', q: 'p', k: 'p', s: 's', ok: null })

  it('wouldCreateCycle terminates and refuses to attach below the cycle', () => {
    expect(wouldCreateCycle(bad, 'ok', 'p')).toBe(true)
    expect(wouldCreateCycle(bad, 'ok', 'k')).toBe(true)
    expect(wouldCreateCycle(bad, 'ok', 's')).toBe(true)
  })

  it('still allows the moves that repair it', () => {
    expect(wouldCreateCycle(bad, 'p', null)).toBe(false)
    expect(wouldCreateCycle(bad, 'p', 'ok')).toBe(false)
    expect(wouldCreateCycle(bad, 's', null)).toBe(false)
  })

  it('depthAfterMove terminates, counting each node once', () => {
    expect(depthAfterMove(bad, 'p', null)).toBe(2) // p > q and p > k
    expect(depthAfterMove(bad, 's', 'ok')).toBe(2)
    expect(depthAfterMove(bad, 'ok', 'k')).toBe(4) // k, p, q, then ok
  })
})
