import { EmptyState } from '@graphbrain/ui'
import { Link } from 'react-router'
import { plural } from '../../lib/company'
import { toProject, useProject } from '../../lib/projects'
import { useRows } from '../../lib/rows'

/** Stands in for the board and the list until Task 16 replaces all of this. */
export function ProjectView() {
  const { project, manages, path } = useProject()
  const n = useRows<{ n: number }>(
    'select 1 as id, count(*) as n from tasks where project_id = ? and parent_id is null and deleted_at is null',
    [project.id],
  )?.[0]?.n
  if (n === undefined) return null
  return (
    <EmptyState
      title={n === 0 ? 'No tasks yet' : plural(n, 'task')}
      action={
        manages && (
          <Link className="ui-btn" to={path('/settings')} state={toProject(project)}>
            Project settings
          </Link>
        )
      }
    >
      {n === 0 ? 'Statuses, people and labels are ready in the settings of the project.' : 'The board and the list are not built yet.'}
    </EmptyState>
  )
}
