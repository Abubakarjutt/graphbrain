import { Button, EmptyState, Table, useToast, type Column } from '@graphbrain/ui'
import { useMemo } from 'react'
import { ManagersOnly } from '../components/project/ManagersOnly'
import { ProjectSubpage } from '../components/project/ProjectHead'
import { restoreTask } from '../data/tasks'
import { plural } from '../lib/company'
import { dayOf, goneIn } from '../lib/days'
import { useActor } from '../lib/directory'
import { useNow } from '../lib/now'
import { useProject } from '../lib/projects'
import { useRows } from '../lib/rows'

type Deleted = {
  id: string
  title: string
  number: number | null
  deletedAt: string
  parentTitle: string | null
  parentDeletedAt: string | null
  /** Subtasks that went with it, and come back with it. */
  subtasks: number
}
const DELETED = `select t.id, t.title, t.number, t.deleted_at as deletedAt, p.title as parentTitle, p.deleted_at as parentDeletedAt,
    (select count(*) from tasks s where s.parent_id = t.id and s.deleted_at = t.deleted_at) as subtasks
  from tasks t left join tasks p on p.id = t.parent_id
  where t.project_id = ? and t.deleted_at is not null and p.deleted_at is not t.deleted_at
  order by t.deleted_at desc, t.id`
const idOf = (task: Deleted) => task.id

/** What was deleted in the last 30 days. Managers can bring it back, also offline. */
export function ProjectBin() {
  return (
    <ProjectSubpage title="Bin">
      <ManagersOnly>
        <Bin />
      </ManagersOnly>
    </ProjectSubpage>
  )
}

function Bin() {
  const { project, archived } = useProject()
  const actor = useActor()
  const toast = useToast()
  const now = useNow()
  const tasks = useRows<Deleted>(DELETED, [project.id])
  const columns = useMemo((): Column<Deleted>[] => {
    const restore = async ({ id, title }: Deleted) => {
      const outcome = await restoreTask(actor, { id })
      toast(outcome.ok ? `${title} restored` : outcome.message)
    }
    return [
      {
        key: 'task',
        header: 'Task',
        cell: (task) => (
          <div className="who">
            {task.number !== null && (
              <span className="key">
                {project.key}-{task.number}
              </span>
            )}
            <b className="ui-trunc who-tight">{task.title}</b>
            {task.subtasks > 0 && <span className="faint bin-more">with {plural(task.subtasks, 'subtask')}</span>}
            {task.parentTitle !== null && <span className="faint bin-more ui-trunc">Subtask of {task.parentTitle}</span>}
          </div>
        ),
      },
      { key: 'deleted', header: 'Deleted', width: '110px', hideBelow: 640, cell: (task) => dayOf(task.deletedAt, now) },
      { key: 'gone', header: 'Gone for good', width: { base: '120px', 480: '96px' }, cell: (task) => goneIn(task.deletedAt, now) },
      {
        key: 'restore',
        header: 'Restore',
        width: '104px',
        cell: (task) => (
          <Button
            className="bin-restore"
            aria-label={`Restore ${task.title}`}
            unavailable={
              archived
                ? 'This project is archived. Restore it first.'
                : task.parentDeletedAt !== null
                  ? 'The task it belongs to is in the bin too. Restore that one first.'
                  : undefined
            }
            onClick={() => void restore(task)}
          >
            Restore
          </Button>
        ),
      },
    ]
  }, [actor, toast, project.key, archived, now])
  const rows = useMemo(() => tasks && [...tasks], [tasks])
  if (!rows) return null
  return (
    <Table
      label="Deleted tasks"
      columns={columns}
      rows={rows}
      rowKey={idOf}
      empty={
        <EmptyState title="The bin is empty">
          Deleted tasks stay here for 30 days, with their comments and files. Until then you can bring them back.
        </EmptyState>
      }
    />
  )
}
