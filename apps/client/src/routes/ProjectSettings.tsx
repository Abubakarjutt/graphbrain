import { useEffect, useId, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { AboutChanges } from '../components/ChangeLists'
import { DetailsSection } from '../components/project/DetailsSection'
import { EndSection } from '../components/project/EndSection'
import { LabelsSection } from '../components/project/LabelsSection'
import { ManagersOnly } from '../components/project/ManagersOnly'
import { PeopleSection } from '../components/project/PeopleSection'
import { ProjectSubpage } from '../components/project/ProjectHead'
import { StatusesSection } from '../components/project/StatusesSection'
import { useChanges, type Change } from '../lib/changes'
import { useDirectory } from '../lib/directory'
import { useLabels, useProject, useProjectPeople, useStatuses } from '../lib/projects'

/** For managers. All of it works offline, except deleting the project. */
export function ProjectSettings() {
  return (
    <ProjectSubpage
      title="Project settings"
      offlineNote="Everything here works offline and uploads later, except deleting the project."
    >
      <ManagersOnly>
        <Sections />
      </ManagersOnly>
    </ProjectSubpage>
  )
}

function Sections() {
  const { project } = useProject()
  const { hash } = useLocation()
  const { queued, refusals } = useChanges()
  const directory = useDirectory()
  const statuses = useStatuses(project.id)
  const labels = useLabels(project.id)
  const people = useProjectPeople(project.id, directory)
  const ready = directory !== undefined && statuses !== undefined && labels !== undefined && people !== undefined
  // "Change people" leads here.
  useEffect(() => {
    if (!ready || hash !== '#people') return
    const heading = document.querySelector<HTMLElement>('#people h2')
    heading?.scrollIntoView({ block: 'start' })
    heading?.focus({ preventScroll: true })
  }, [ready, hash])
  // All at once, or the sections push each other down.
  if (!ready) return null
  const here = new Set([project.id, ...[...statuses, ...labels].map(({ id }) => id)])
  const about = ({ aboutId }: Change) => aboutId !== undefined && here.has(aboutId)
  return (
    <div className="settings project-settings">
      <AboutChanges pending={queued.some(about)} refusals={refusals} about={about} />
      <Section name="Details">
        <DetailsSection />
      </Section>
      <Section id="people" name="People" intro="Managers hand out work and change these settings. Members see everything and do their tasks.">
        <PeopleSection people={people} directory={directory} />
      </Section>
      <Section name="Statuses" intro="The columns of the board, from left to right. The kind decides what counts as open or finished.">
        <StatusesSection statuses={statuses} />
      </Section>
      <Section name="Labels">
        <LabelsSection labels={labels} />
      </Section>
      <Section name="Archive or delete">
        <EndSection />
      </Section>
    </div>
  )
}

function Section({ id, name, intro, children }: { id?: string; name: string; intro?: string; children: ReactNode }) {
  const heading = useId()
  return (
    <section id={id} className="set" aria-labelledby={heading}>
      <h2 id={heading} tabIndex={-1}>
        {name}
      </h2>
      {intro && <p className="set-intro">{intro}</p>}
      {children}
    </section>
  )
}
