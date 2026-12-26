/**
 * Rules for the department tree and the line-manager chain. `parentOf` maps each
 * node to its parent (null for a root). Synced data may already contain a cycle,
 * so every walk here remembers what it has visited.
 */
export const MAX_DEPARTMENT_DEPTH = 6

/** `start` and its ancestors, nearest first, each once. */
function chainFrom(parentOf: Map<string, string | null>, start: string | null): Set<string> {
  const chain = new Set<string>()
  for (let id = start; id !== null && !chain.has(id); id = parentOf.get(id) ?? null) {
    chain.add(id)
  }
  return chain
}

/**
 * True if the move would leave `nodeId` on a loop, or below one that already
 * exists. Moving a node out of an existing loop is allowed, so it can be repaired.
 */
export function wouldCreateCycle(
  parentOf: Map<string, string | null>,
  nodeId: string,
  newParentId: string | null,
): boolean {
  let id = newParentId
  const seen = new Set<string>()
  while (id !== null) {
    if (id === nodeId || seen.has(id)) return true
    seen.add(id)
    id = parentOf.get(id) ?? null
  }
  return false
}

/**
 * The level of the deepest node in `nodeId`'s subtree once it sits under
 * `newParentId`, counting a root as 1. Check wouldCreateCycle first: the number
 * means nothing for a move that creates a cycle.
 */
export function depthAfterMove(
  parentOf: Map<string, string | null>,
  nodeId: string,
  newParentId: string | null,
): number {
  const childrenOf = new Map<string, string[]>()
  for (const [child, parent] of parentOf) {
    if (parent === null) continue
    const siblings = childrenOf.get(parent)
    if (siblings) siblings.push(child)
    else childrenOf.set(parent, [child])
  }

  const seen = new Set([nodeId])
  let level = [nodeId]
  let height = 0
  while (level.length > 0) {
    height += 1
    const next: string[] = []
    for (const id of level) {
      for (const child of childrenOf.get(id) ?? []) {
        if (seen.has(child)) continue
        seen.add(child)
        next.push(child)
      }
    }
    level = next
  }

  return chainFrom(parentOf, newParentId).size + height
}
