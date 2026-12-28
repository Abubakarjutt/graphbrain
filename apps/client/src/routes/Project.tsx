import { useMemo } from 'react'
import { useParams } from 'react-router'
import { Page } from '../components/Shell'
import { Swatch } from '../components/project/Marks'
import { ArchivedNotice, PeopleStack, ProjectMenu } from '../components/project/ProjectHead'
import { ProjectView, TaskButtons, ViewTabs } from '../components/project/ProjectView'
import { useProjectView } from '../components/project/useProjectView'
import { TaskPanel } from '../components/task/TaskPanel'
import { useProject } from '../lib/projects'

/** `/p/:key/:taskId?`: the project itself, with a task beside it. ProjectRoute has found the project already. */
export function Project() {
  const { project } = useProject()
  const view = useProjectView()
  const { taskId } = useParams()
  // Up and down in the panel: through what is shown, or through the subtasks beside this one.
  const order = useMemo(() => {
    if (!view.ready || !taskId) return []
    const { columns, tasks } = view.ready
    const siblings = tasks.subtasks.get(tasks.byId.get(taskId)?.parentId ?? '')
    return (siblings ?? columns.flatMap((column) => column.tasks)).map(({ id }) => id)
  }, [view.ready, taskId])
  return (
    <Page
      title={project.name}
      media={<Swatch colour={project.colour} />}
      actions={
        <>
          <ViewTabs view={view} />
          <div className="grow" />
          <PeopleStack />
          <TaskButtons view={view} />
          <ProjectMenu />
        </>
      }
      panel={
        taskId && (
          <TaskPanel
            ref={view.panel}
            taskId={taskId}
            order={order}
            onOpen={view.open}
            onClose={view.close}
            returnFocus={() => view.focus(taskId)}
          />
        )
      }
    >
      <ArchivedNotice />
      <ProjectView view={view} />
    </Page>
  )
}
