import { Button, Dialog, IconButton } from '@graphbrain/ui'
import { useRef, useState } from 'react'
import { deleteLabel, saveLabel } from '../../data/projects'
import { plural } from '../../lib/company'
import { useActor } from '../../lib/directory'
import { freshColour, useProject, type Label } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { AddRow, InlineName, RowProblem, useRowChanges } from './Inline'
import { ColourButton, Dot } from './Marks'

const COUNTS = `select l.label_id as id, count(distinct l.task_id) as n from task_labels l
  join tasks t on t.id = l.task_id where l.project_id = ? and t.deleted_at is null group by l.label_id`

export function LabelsSection({ labels }: { labels: readonly Label[] }) {
  const { project, archived } = useProject()
  const actor = useActor()
  const counts = useRows<{ id: string; n: number }>(COUNTS, [project.id])
  const { run, problemOf } = useRowChanges()
  const [deleting, setDeleting] = useState<Label | null>(null)
  const adding = useRef<HTMLDivElement>(null)
  const countOf = (id: string) => counts?.find((one) => one.id === id)?.n ?? 0

  return (
    <>
      {labels.length === 0 && (
        <p className="set-none">
          No labels yet. {!archived && 'They mark what tasks have in common, such as Bug or Design, and the board can be filtered by them.'}
        </p>
      )}
      <ul className="set-list">
        {labels.map(({ id, name, colour }) => (
          <li key={id}>
            <div className="set-row">
              {archived ? (
                <>
                  <Dot colour={colour} />
                  <span className="set-name ui-trunc">{name}</span>
                </>
              ) : (
                <>
                  <ColourButton
                    of={name}
                    value={colour}
                    onChange={(one) => void run(id, saveLabel(actor, { projectId: project.id, id, colour: one }))}
                  >
                    <Dot colour={colour} />
                  </ColourButton>
                  <InlineName
                    value={name}
                    label={`Name of ${name}`}
                    onSave={(text) => saveLabel(actor, { projectId: project.id, id, name: text })}
                  />
                </>
              )}
              <span className="faint set-count">{plural(countOf(id), 'task')}</span>
              {!archived && (
                <IconButton icon="bin" label={`Delete ${name}`} tip="Delete" onClick={() => setDeleting({ id, name, colour })} />
              )}
            </div>
            <RowProblem>{problemOf(id)}</RowProblem>
          </li>
        ))}
      </ul>
      {!archived && (
        <div ref={adding}>
          <AddRow
            label="New label"
            placeholder="Such as Design"
            button="Add label"
            onAdd={(name) => saveLabel(actor, { projectId: project.id, name, colour: freshColour(labels) })}
          />
        </div>
      )}
      {deleting && counts && (
        <Dialog
          open
          title={`Delete ${deleting.name}?`}
          onClose={() => setDeleting(null)}
          onSubmit={() => {
            const { id, name } = deleting
            setDeleting(null)
            void run(id, deleteLabel(actor, { id }), `${name} deleted`).then((gone) => {
              if (gone) adding.current?.querySelector('input')?.focus() // the button that was pressed goes away
            })
          }}
          footer={
            <>
              <Button variant="quiet" onClick={() => setDeleting(null)}>
                Keep it
              </Button>
              <Button type="submit" variant="danger">
                Delete label
              </Button>
            </>
          }
        >
          <p>
            {countOf(deleting.id) === 0
              ? 'No task has it.'
              : `${plural(countOf(deleting.id), 'task')} ${countOf(deleting.id) === 1 ? 'loses' : 'lose'} it. The tasks themselves stay.`}
          </p>
        </Dialog>
      )}
    </>
  )
}
