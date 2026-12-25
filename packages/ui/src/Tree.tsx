import { useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Icon } from './Icon'
import { useRovingItems, type OpenProps } from './useRovingItems'

export type TreeNode = {
  id: string
  label: string
  /** At the end of the row: a count, a lead. */
  detail?: ReactNode
  children?: TreeNode[]
}

export type TreeHandle = {
  /** As focusRow() of a Table. Unfolds what the item is in. */
  focusItem: (id?: string) => void
}

type Item = { node: TreeNode; parent: string | null; level: number; position: number; size: number }

function flatten(nodes: TreeNode[], folded: Set<string>, level = 1, parent: string | null = null): Item[] {
  return nodes.flatMap((node, i) => [
    { node, parent, level, position: i + 1, size: nodes.length },
    ...(folded.has(node.id) ? [] : flatten(node.children ?? [], folded, level + 1, node.id)),
  ])
}

function pathTo(id: string, nodes: TreeNode[]): string[] | null {
  for (const node of nodes) {
    if (node.id === id) return []
    const rest = pathTo(id, node.children ?? [])
    if (rest) return [node.id, ...rest]
  }
  return null
}

export type TreeProps = OpenProps & {
  ref?: Ref<TreeHandle>
  label: string
  nodes: TreeNode[]
  /** An EmptyState for when there are no nodes. As for a Table. */
  empty?: ReactNode
}

/** A tree that starts unfolded. Right and Left unfold, fold and move between levels. */
export function Tree({ ref, label, nodes, empty, ...open }: TreeProps) {
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const { openId = null } = open
  const unfold = (above: string[] | null) => {
    if (above?.some((id) => folded.has(id))) setFolded(new Set([...folded].filter((id) => !above.includes(id))))
  }
  // Shows the open item when it opens, arrives or moves. In between it can be folded away.
  const openPath = useMemo(() => (openId === null ? null : pathTo(openId, nodes)), [openId, nodes])
  const place = JSON.stringify([openId, openPath])
  const [lastPlace, setLastPlace] = useState(place)
  if (place !== lastPlace) {
    setLastPlace(place)
    unfold(openPath)
  }

  const container = useRef<HTMLDivElement>(null)
  const items = useMemo(() => flatten(nodes, folded), [nodes, folded])
  const ids = useMemo(() => items.map((item) => item.node.id), [items])
  const roving = useRovingItems(ids, open, container, container)
  useImperativeHandle(ref, () => ({
    focusItem(id) {
      if (id !== undefined) unfold(pathTo(id, nodes))
      roving.focusItem(id)
    },
  }))

  function fold(id: string, on: boolean) {
    const next = new Set(folded)
    if (on) next.add(id)
    else next.delete(id)
    setFolded(next)
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (roving.handleKey(e)) return e.preventDefault()
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).parentElement !== e.currentTarget) return
    e.preventDefault()
    const at = ids.indexOf(roving.current!)
    const { node, parent } = items[at]!
    const isFolded = folded.has(node.id)
    if (e.key === 'ArrowRight') {
      if (!node.children?.length) return
      if (isFolded) fold(node.id, false)
      else roving.moveTo(at + 1)
    } else if (node.children?.length && !isFolded) fold(node.id, true)
    else if (parent !== null) roving.moveTo(ids.indexOf(parent))
  }

  return (
    <div
      ref={container}
      role={items.length > 0 ? 'tree' : 'group'}
      aria-label={label}
      tabIndex={items.length > 0 ? undefined : -1}
      className="ui-tree"
      {...roving.props}
      onKeyDown={onKeyDown}
    >
      {roving.watcher}
      {items.length === 0 && empty}
      {items.map(({ node, level, position, size }) => {
        const branch = Boolean(node.children?.length)
        const isFolded = folded.has(node.id)
        return (
          <div
            key={node.id}
            role="treeitem"
            data-id={node.id}
            tabIndex={node.id === roving.current ? 0 : -1}
            aria-level={level}
            aria-posinset={position}
            aria-setsize={size}
            aria-expanded={branch ? !isFolded : undefined}
            aria-selected={open.onOpen ? node.id === openId : undefined}
            className="ui-tree-item"
            style={{ paddingLeft: 12 + (level - 1) * 20 }}
          >
            {/* For the mouse. The keyboard has Left and Right on the item itself. */}
            <span
              className="ui-tree-toggle"
              aria-hidden="true"
              onClick={(e) => {
                if (!branch) return
                e.preventDefault() // not a click on the item
                fold(node.id, !isFolded)
              }}
            >
              {branch && <Icon name={isFolded ? 'right' : 'down'} />}
            </span>
            <span className="ui-trunc">{node.label}</span>
            {node.detail !== undefined && <span className="ui-tree-detail">{node.detail}</span>}
          </div>
        )
      })}
    </div>
  )
}
