import { Tree, type TreeHandle, type TreeNode, type TreeProps } from '@graphbrain/ui'
import { useMemo, type Ref } from 'react'
import { plural } from '../lib/company'
import { byName, type Department } from '../lib/directory'
import { PendingMark } from './ChangeLists'

const detail = ({ leadName, people, pending }: Department) => (
  <span className="department-detail">
    {pending && <PendingMark />}
    <span className="department-lead ui-trunc">{leadName ?? <span className="faint">No lead</span>}</span>
    <span className="department-count">{plural(people.length, 'person', 'people')}</span>
  </span>
)

function nodesOf(departments: Department[]): TreeNode[] {
  const inside = new Map<string | null, Department[]>()
  for (const one of departments) {
    const siblings = inside.get(one.parentId)
    if (siblings) siblings.push(one)
    else inside.set(one.parentId, [one])
  }
  const below = (parent: string | null): TreeNode[] =>
    (inside.get(parent) ?? [])
      .sort(byName)
      .map((one) => ({ id: one.id, label: one.name, detail: detail(one), children: below(one.id) }))
  return below(null)
}

/** Every department under the one it is in, with its lead and how many people it has. */
export function DepartmentTree({
  departments,
  ...props
}: { departments: Department[]; ref?: Ref<TreeHandle> } & Omit<TreeProps, 'nodes' | 'label' | 'ref'>) {
  const nodes = useMemo(() => nodesOf(departments), [departments])
  return <Tree label="Departments" nodes={nodes} {...props} />
}
