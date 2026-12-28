import { announce, useToast } from '@graphbrain/ui'
import { useEffect, useRef, useState } from 'react'
import { createTask } from '../../data/tasks'
import { useActor } from '../../lib/directory'
import type { Status } from '../../lib/projects'

/** Where titles are typed, one task after the other. They go last in the status, right above it. */
export function QuickAdd({
  projectId,
  status,
  onAdded,
  onClose,
}: {
  projectId: string
  status: Status
  /** With the status. */
  onAdded: (statusId: string) => void
  onClose: () => void
}) {
  const actor = useActor()
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLLIElement>(null)
  const show = () => box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  useEffect(() => {
    field.current?.focus({ preventScroll: true })
    show()
  }, [])

  async function add() {
    if (!title.trim()) return
    setTitle('') // so that the next one can be typed at once
    const outcome = await createTask(actor, { projectId, statusId: status.id, title })
    if (outcome.ok) {
      announce('Task added')
      onAdded(status.id)
      return setTimeout(show, 60) // below the new task
    }
    if (field.current && field.current.value === '') setTitle(title)
    else toast(`“${title.slice(0, 40)}” was not added`)
    setProblem(outcome.message)
  }

  return (
    <li ref={box} className="quick">
      <textarea
        ref={field}
        rows={2}
        aria-label="Title of the new task"
        aria-invalid={problem ? true : undefined}
        placeholder="What has to be done?"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value.replace(/\s*\n\s*/g, ' '))
          setProblem(null)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            void add()
          } else if (e.key === 'Escape') {
            e.preventDefault() // the panel stays open
            onClose()
          }
        }}
      />
      {problem && (
        <div className="ui-error" role="alert">
          {problem}
        </div>
      )}
      <div className="quick-foot">
        <span className="ui-trunc">{status.name}, no assignee</span>
        <span>
          <kbd>↩</kbd> Add <kbd>esc</kbd> Close
        </span>
      </div>
    </li>
  )
}
