import { PRIORITIES } from '@graphbrain/domain'
import { Button, Icon } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { partOf } from '../../lib/projects'
import { DUE_CHOICES, NO_FILTERS, type DueChoice, type Filters } from '../../lib/tasks'
import { Dot, StatusMark } from './Marks'
import { AssigneeMark, PRIORITY_NAMES, PriorityMark } from './TaskMarks'
import type { ProjectViewState } from './useProjectView'

const TITLES: Record<keyof Filters, string> = {
  who: 'Assignee',
  status: 'Status',
  priority: 'Priority',
  label: 'Label',
  due: 'Due date',
}
type Choice = { value: string; name: string; media?: ReactNode }

/** All there is to choose, by kind. Kinds without choices are left out. */
function choicesOf({ ready, assigneeOf, filters }: ProjectViewState): [keyof Filters, Choice[]][] {
  if (!ready) return []
  const statuses = ready.columns.map(({ status }) => status)
  const here = ready.people.map(({ person }) => person.id)
  // Somebody who left the project meanwhile can still be chosen.
  const who = [...here, ...[...filters.who].filter((id) => id !== '' && !here.includes(id))]
  const all: [keyof Filters, Choice[]][] = [
    [
      'who',
      [
        { value: '', name: 'No one', media: <AssigneeMark person={undefined} /> },
        ...who.map((id) => ({ value: id, name: assigneeOf(id)!.name, media: <AssigneeMark person={assigneeOf(id)} /> })),
      ],
    ],
    [
      'status',
      statuses.map((one) => ({
        value: one.id,
        name: one.name,
        media: <StatusMark category={one.category} colour={one.colour} part={partOf(statuses, one.id)} />,
      })),
    ],
    ['priority', PRIORITIES.toReversed().map((one) => ({ value: one, name: PRIORITY_NAMES[one], media: <PriorityMark priority={one} /> }))],
    ['label', ready.labels.map(({ id, name, colour }) => ({ value: id, name, media: <Dot colour={colour} /> }))],
    ['due', (Object.keys(DUE_CHOICES) as DueChoice[]).map((one) => ({ value: one, name: DUE_CHOICES[one] }))],
  ]
  return all.filter(([, choices]) => choices.length > 0)
}

const toggled = (filters: Filters, kind: keyof Filters, value: string): Filters => {
  const now = new Set<string>(filters[kind])
  if (!now.delete(value)) now.add(value)
  return { ...filters, [kind]: now }
}

export function FilterChoices({ view, onDone }: { view: ProjectViewState; onDone: () => void }) {
  return (
    <>
      {choicesOf(view).map(([kind, choices]) => (
        <fieldset key={kind}>
          <legend>{TITLES[kind]}</legend>
          {choices.map(({ value, name, media }) => (
            <label key={value} className="ui-menu-item">
              <input
                type="checkbox"
                checked={(view.filters[kind] as ReadonlySet<string>).has(value)}
                onChange={() => view.filter(toggled(view.filters, kind, value))}
              />
              {media}
              <span className="ui-menu-label ui-trunc">{name}</span>
            </label>
          ))}
        </fieldset>
      ))}
      <div className="filter-foot">
        <Button variant="quiet" onClick={() => view.filter(NO_FILTERS)}>
          Clear
        </Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </>
  )
}

/** What is chosen, below the heading. */
export function FilterChips({ view, focusFilter }: { view: ProjectViewState; focusFilter: () => void }) {
  if (view.on === 0) return null
  const change = (next: Filters) => {
    view.filter(next)
    focusFilter() // the pressed button goes away
  }
  return (
    <div className="chips">
      {choicesOf(view).flatMap(([kind, choices]) =>
        choices
          .filter(({ value }) => (view.filters[kind] as ReadonlySet<string>).has(value))
          .map(({ value, name }) => (
            <span key={`${kind} ${value}`} className="chip">
              <span>{TITLES[kind]}</span> {name}
              <button
                type="button"
                aria-label={`Remove filter ${TITLES[kind]} ${name}`}
                onClick={() => change(toggled(view.filters, kind, value))}
              >
                <Icon name="x" />
              </button>
            </span>
          )),
      )}
      <Button variant="quiet" onClick={() => change(NO_FILTERS)}>
        Clear all
      </Button>
    </div>
  )
}
