import { Icon, IconButton, MenuItem, Popover, Button, Dialog, useToast } from '@graphbrain/ui'
import { useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import type { Outcome } from '../../data/actions'
import { archiveProject, unarchiveProject } from '../../data/projects'
import { plural } from '../../lib/company'
import { useActor, useDirectory } from '../../lib/directory'
import { toProject, useProject, useProjectPeople } from '../../lib/projects'
import { Notice } from '../Notice'
import { PersonAvatar } from '../PersonAvatar'
import { Page } from '../Shell'
import { Swatch } from './Marks'

export const MANAGERS_ONLY = 'Only a project manager can do this.'

/** Archives after a question, and restores at once. Both work offline. */
export function useArchiving() {
  const { project } = useProject()
  const actor = useActor()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const run = async (change: Promise<Outcome>, done: string, undo?: () => void) => {
    const outcome = await change
    toast(outcome.ok ? done : outcome.message, outcome.ok && undo ? { label: 'Undo', run: undo } : undefined)
  }
  const restore = () => void run(unarchiveProject(actor, project), `${project.name} restored`)
  return {
    ask: () => setAsking(true),
    restore,
    dialog: (
      <Dialog
        open={asking}
        title={`Archive ${project.name}?`}
        onClose={() => setAsking(false)}
        onSubmit={() => {
          setAsking(false)
          void run(archiveProject(actor, project), `${project.name} archived`, restore)
        }}
        footer={
          <>
            <Button variant="quiet" onClick={() => setAsking(false)}>
              Keep it active
            </Button>
            <Button type="submit" variant="primary">
              Archive
            </Button>
          </>
        }
      >
        <p>
          It leaves the sidebar and My tasks. Its people can still read it under All projects, but nobody can change
          anything in it until a manager restores it.
        </p>
      </Dialog>
    ),
  }
}

/** One of the pages of a project: its settings or its bin. The project itself has its own heading. */
export function ProjectSubpage({ title, offlineNote, children }: { title: string; offlineNote?: string; children: ReactNode }) {
  const { project, path } = useProject()
  return (
    <Page
      title={title}
      offlineNote={offlineNote}
      before={
        <span className="crumb-project">
          <Swatch colour={project.colour} />
          <Link className="ui-trunc" to={path()} state={toProject(project)}>
            {project.name}
          </Link>
          <Icon name="right" />
        </span>
      }
      actions={
        <>
          <div className="grow" />
          <ProjectMenu />
        </>
      }
    >
      <ArchivedNotice />
      {children}
    </Page>
  )
}

/** Below the heading of every page of an archived project. */
export function ArchivedNotice() {
  const { archived, manages } = useProject()
  const { restore } = useArchiving()
  if (!archived) return null
  return (
    <Notice icon="archive" action={manages && <Button onClick={restore}>Restore project</Button>}>
      This project is archived. You can read everything in it, but nothing can be changed
      {manages ? '.' : ' until a manager restores it.'}
    </Notice>
  )
}

/** Everybody on the project, behind their faces. */
export function PeopleStack() {
  const { project, manages, path } = useProject()
  const people = useProjectPeople(project.id, useDirectory())
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  if (!people) return null
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="stack"
        title="People on this project"
        aria-label={`${plural(people.length, 'person', 'people')} on this project`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {people.length === 0 && <Icon name="people" />}
        {people.slice(0, 4).map(({ person }) => (
          <PersonAvatar key={person.id} name={person.name} path={person.photo} />
        ))}
        {people.length > 4 && (
          <span className="ui-avatar stack-more" aria-hidden="true">
            +{people.length - 4}
          </span>
        )}
      </button>
      <Popover open={open} anchor={anchor} alignEnd label="People on this project" onClose={() => setOpen(false)}>
        {people.length === 0 && <p className="menu-why">Nobody is on this project yet.</p>}
        {people.map(({ person, role, manages }) => (
          <div key={person.id} className="ui-menu-item stack-person">
            <PersonAvatar name={person.name} path={person.photo} />
            <span className="ui-menu-label ui-trunc">{person.name}</span>
            <small>{manages ? 'Manager' : person.role === 'guest' ? 'Guest' : role === 'manager' ? 'Lost the permission' : ''}</small>
          </div>
        ))}
        {manages && (
          <>
            <hr />
            <button
              type="button"
              className="ui-menu-item"
              onClick={() => {
                setOpen(false)
                void navigate(path('/settings#people'), { state: toProject(project) })
              }}
            >
              <Icon name="people" />
              <span className="ui-menu-label">Change people</span>
            </button>
          </>
        )}
      </Popover>
    </>
  )
}

export function ProjectMenu() {
  const { project, manages, archived, path } = useProject()
  const navigate = useNavigate()
  const archiving = useArchiving()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const go = (page: string) => void navigate(path(page), { state: toProject(project) })
  const unavailable = manages ? undefined : MANAGERS_ONLY
  return (
    <span ref={anchor}>
      <IconButton
        ref={button}
        icon="more"
        label="More about this project"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      <Popover open={open} anchor={button} alignEnd menu label="Project" onClose={() => setOpen(false)}>
        <MenuItem icon="gear" unavailable={unavailable} onSelect={() => go('/settings')}>
          Project settings
        </MenuItem>
        <MenuItem icon="bin" unavailable={unavailable} onSelect={() => go('/bin')}>
          Bin
        </MenuItem>
        <MenuItem icon="archive" unavailable={unavailable} onSelect={archived ? archiving.restore : archiving.ask}>
          {archived ? 'Restore project' : 'Archive project'}
        </MenuItem>
        {!manages && (
          <p className="menu-why" role="none">
            {MANAGERS_ONLY}
          </p>
        )}
      </Popover>
      {archiving.dialog}
    </span>
  )
}
