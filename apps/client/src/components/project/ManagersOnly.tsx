import { EmptyState } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useDirectory } from '../../lib/directory'
import { toProject, useProject, useProjectPeople } from '../../lib/projects'

const list = new Intl.ListFormat('en', { type: 'conjunction' })

/** In place of what only managers may use, for somebody who has the address. */
export function ManagersOnly({ children }: { children: ReactNode }) {
  const { project, manages, path } = useProject()
  const people = useProjectPeople(project.id, useDirectory())
  if (manages) return children
  if (!people) return null // or it would say for a moment that nobody does
  const managers = people.filter((one) => one.manages).map(({ person }) => person.name)
  return (
    <EmptyState
      title="Only a project manager can open this"
      action={
        <Link className="ui-btn" to={path()} state={toProject(project)}>
          Back to {project.name}
        </Link>
      }
    >
      {project.role === 'manager'
        ? 'You no longer have the permission to manage projects. An admin can give it back to you.'
        : managers.length > 0
          ? `${list.format(managers)} ${managers.length === 1 ? 'manages' : 'manage'} this project.`
          : 'Nobody manages this project right now. An admin can help.'}
    </EmptyState>
  )
}
