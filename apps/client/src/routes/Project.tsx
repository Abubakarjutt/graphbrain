import { Page } from '../components/Shell'
import { Swatch } from '../components/project/Marks'
import { ArchivedNotice, PeopleStack, ProjectMenu } from '../components/project/ProjectHead'
import { ProjectView } from '../components/project/ProjectView'
import { useProject } from '../lib/projects'

/**
 * `/p/:key/:taskId?`: the project itself. ProjectRoute has found it already.
 * Task 16 puts Board and List, Filter and New task in `actions`, around the people.
 * Task 17 gives `panel` the task that `useParams().taskId` names.
 */
export function Project() {
  const { project } = useProject()
  return (
    <Page
      title={project.name}
      media={<Swatch colour={project.colour} />}
      actions={
        <>
          <div className="grow" />
          <PeopleStack />
          <ProjectMenu />
        </>
      }
    >
      <ArchivedNotice />
      <ProjectView />
    </Page>
  )
}
