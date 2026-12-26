import { can } from '@graphbrain/domain'
import { Button, EmptyState, ListHints, type SidePanelHandle, type TreeHandle } from '@graphbrain/ui'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { DepartmentPanel, NewDepartmentDialog } from '../components/DepartmentPanel'
import { DepartmentTree } from '../components/DepartmentTree'
import { Page } from '../components/Shell'
import { companyPath, plural, useCompany } from '../lib/company'
import { useDirectory } from '../lib/directory'
import { useArrowsInto, useShortcuts } from '../lib/shortcuts'

/** `/departments` and `/departments/:departmentId`: the tree, and one of them beside it. */
export function Departments() {
  const company = useCompany()
  const { departmentId } = useParams()
  const navigate = useNavigate()
  const directory = useDirectory()
  const tree = useRef<TreeHandle>(null)
  const panel = useRef<SidePanelHandle>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null)
  const [created, setCreated] = useState<string | null>(null)
  const structure = can(company.role, 'org.editStructure')
  const open = departmentId === undefined ? undefined : directory?.department.get(departmentId)

  const show = (id: string) => {
    if (id === departmentId) return
    setEditing(null)
    void navigate(companyPath(company, `/departments/${id}`), { replace: departmentId !== undefined })
  }
  const close = () => {
    setEditing(null)
    if (departmentId !== undefined) void navigate(companyPath(company, '/departments'))
  }
  const edit = () => {
    if (open && structure) setEditing(open.id)
  }
  useShortcuts({ e: editing ? undefined : edit })
  useArrowsInto(() => tree.current?.focusItem())
  const openId = open?.id
  useEffect(() => {
    if (openId && document.activeElement === document.body) tree.current?.focusItem(openId)
  }, [openId])

  // Only when it is in the tree: until then its panel has nothing to show.
  const arrived = created !== null && Boolean(directory?.department.has(created))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` is new in every render, and `arrived` ends it
  useEffect(() => {
    if (!arrived) return
    setCreated(null)
    show(created!)
  })

  const create = (parentId: string | null) => setCreating({ parentId })
  return (
    <Page
      title="Departments"
      offlineNote={
        structure
          ? 'Everything on this page works offline. Your changes upload later.'
          : 'You can still browse the departments.'
      }
      actions={
        <>
          <div className="grow" />
          {structure && (
            <Button variant="primary" icon="plus" aria-label="New department" onClick={() => create(null)}>
              New department
            </Button>
          )}
        </>
      }
      panel={
        open &&
        directory && (
          <DepartmentPanel
            ref={panel}
            department={open}
            directory={directory}
            editing={editing === open.id}
            onEdit={edit}
            onEdited={() => setEditing(null)}
            onAddInside={() => create(open.id)}
            onOpen={(id) => {
              panel.current?.focusHeading() // the link that was pressed goes away
              show(id)
            }}
            onClose={close}
            returnFocus={() => tree.current?.focusItem()}
          />
        )
      }
    >
      {directory && (
        <>
          <DepartmentTree
            ref={tree}
            departments={directory.departments}
            openId={open?.id ?? null}
            onOpen={show}
            onEnterOpen={() => panel.current?.focusHeading()}
            onMove={(id) => {
              if (open && !editing) show(id)
            }}
            empty={
              <EmptyState
                title="No departments yet"
                action={structure && <Button onClick={() => create(null)}>Create the first one</Button>}
              >
                {structure
                  ? 'Departments show who works together, and guests see only the people of theirs.'
                  : 'They appear here when an admin or HR adds them.'}
              </EmptyState>
            }
          />
          {directory.departments.length > 0 && (
            <ListHints>{plural(directory.departments.length, 'department')}</ListHints>
          )}
          {creating && (
            <NewDepartmentDialog
              parentId={creating.parentId}
              directory={directory}
              onClose={() => setCreating(null)}
              onCreated={(id) => {
                setCreating(null)
                setCreated(id)
              }}
            />
          )}
        </>
      )}
    </Page>
  )
}
