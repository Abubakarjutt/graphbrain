import { Button, EmptyState, useToast } from '@graphbrain/ui'
import { useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { Page } from '../components/Shell'
import { openProject, type ProjectState } from '../data/onDemand'
import { companyPath, useCompany } from '../lib/company'
import { useActor } from '../lib/directory'
import { useOffline } from '../lib/online'
import { openInfo, ProjectContext, projectPath, toProject, useProjects, type Project } from '../lib/projects'
import { useHasSynced } from '../lib/rows'

/**
 * `/p/:key` and everything below it. Finds the project, keeps its content on this device while it is
 * open, and draws the page in it once that is here. `useProject()` gives it to the pages.
 */
export function ProjectRoute() {
  const company = useCompany()
  const projects = useProjects()
  const hasSynced = useHasSynced()
  const project = useProjectInAddress(projects)
  const state = useOpened(project?.id)
  const info = useMemo(() => project && projects && openInfo(company, project, projects), [company, project, projects])

  if (info && state === 'ready') {
    return (
      <ProjectContext value={info}>
        {/* Another project starts fresh. */}
        <Outlet key={info.project.id} />
      </ProjectContext>
    )
  }
  if (!projects) return <Page title="Project">{null}</Page>
  if (!info || state === 'missing') return hasSynced ? <NotThere /> : <Getting name="Project" />
  return <Getting name={info.project.name} known />
}

type Known = { id: string; key: string; uploaded: boolean }

/** By the id in the link, by the one that was open at this address, and otherwise by its key. */
function useProjectInAddress(projects: readonly Project[] | undefined): Project | undefined {
  const { key = '' } = useParams()
  const company = useCompany()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const asked = (location.state as { projectId?: string } | null)?.projectId
  const [known, setKnown] = useState<Known | null>(null)

  const byId = (id: string | undefined) => projects?.find((one) => one.id === id)
  const withKey = projects?.filter((one) => one.key === key.toUpperCase())
  const project =
    byId(asked) ??
    (known?.key === key ? byId(known.id) : undefined) ??
    withKey?.find((one) => one.createdAt !== null) ?? // it keeps its key, and the other one gets another
    withKey?.[0]
  const uploaded = project !== undefined && project.createdAt !== null

  if (project && project.key === key && (known?.id !== project.id || known.key !== key || known.uploaded !== uploaded)) {
    setKnown({ id: project.id, key, uploaded })
  }

  const now = project?.key
  const id = project?.id
  useEffect(() => {
    if (now === undefined || id === undefined || now === key) return
    const from = companyPath(company, `/p/${key}`)
    const rest = location.pathname.toLowerCase().startsWith(from.toLowerCase()) ? location.pathname.slice(from.length) : ''
    void navigate(projectPath(company, { key: now }, rest + location.search + location.hash), {
      replace: true,
      state: toProject({ id }),
    })
    // Somebody who changes it in the settings knows.
    if (known?.id === id && known.key === key && !known.uploaded && uploaded) {
      toast(`${key} was taken, so the key of this project is now ${now}`)
    }
  }, [now, id, uploaded, key, known, company, location, navigate, toast])
  return project
}

/** Asks for the content of a project that is not always on this device. */
function useOpened(id: string | undefined): ProjectState {
  const actor = useActor()
  const [read, setRead] = useState<{ id: string; state: ProjectState } | null>(null)
  useEffect(() => {
    if (id === undefined) return
    const opened = openProject(actor, id)
    const update = () => setRead({ id, state: opened.state.get() })
    const stop = opened.state.subscribe(update)
    update()
    return () => {
      stop()
      opened.close()
    }
  }, [actor, id])
  return read && read.id === id ? read.state : 'loading'
}

const useAllProjects = () => {
  const company = useCompany()
  const navigate = useNavigate()
  return <Button onClick={() => void navigate(companyPath(company, '/projects'))}>All projects</Button>
}

function Getting({ name, known }: { name: string; known?: boolean }) {
  const offline = useOffline()
  const all = useAllProjects()
  return (
    <Page title={name} offlineNote="What is on this device still works.">
      {offline ? (
        <EmptyState title="This project is not on this device" action={all}>
          {known
            ? 'Archived projects, and those you are not on, are downloaded when you open them. Connect, and it appears here.'
            : 'Connect, and it appears here if you are on it.'}
        </EmptyState>
      ) : (
        <div className="getting" role="status">
          Getting this project…
        </div>
      )}
    </Page>
  )
}

function NotThere() {
  const all = useAllProjects()
  return (
    <Page title="Project">
      <EmptyState title="This project is not available" action={all}>
        It was deleted, its key has changed, or you are not on it. A project manager can add you.
      </EmptyState>
    </Page>
  )
}
