import { announce, Icon, useToast } from '@graphbrain/ui'
import { useId, useRef, useState } from 'react'
import type { Outcome } from '../../data/actions'

/**
 * Changes of a list that are saved one by one, at once. What is wrong is shown at the row it is about,
 * until something else is done.
 */
export function useRowChanges() {
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null)
  const toast = useToast()
  return {
    problemOf: (id: string) => (problem?.id === id ? problem.text : undefined),
    async run(id: string, change: Promise<Outcome>, done?: string | (() => void)): Promise<boolean> {
      setProblem(null)
      const outcome = await change
      if (!outcome.ok) setProblem({ id, text: outcome.message })
      else if (typeof done === 'string') toast(done)
      else done?.()
      return outcome.ok
    },
  }
}

export const RowProblem = ({ children }: { children: string | undefined }) =>
  children ? (
    <p className="set-problem" role="alert">
      <Icon name="alert" /> {children}
    </p>
  ) : null

/**
 * What was chosen, from the moment it is chosen: the local database answers a few frames later, and
 * a control would jump back in between.
 */
export function useChosen<T>(value: T): [T, (next: T, change: Promise<Outcome | boolean>) => void] {
  const [chosen, setChosen] = useState<{ from: T; to: T } | null>(null)
  if (chosen && chosen.from !== value) setChosen(null)
  return [
    chosen ? chosen.to : value,
    (to, change) => {
      setChosen({ from: value, to })
      void change.then((outcome) => {
        if (outcome === false || (typeof outcome === 'object' && !(outcome.ok && outcome.changed))) setChosen(null)
      })
    },
  ]
}

/** A name that is changed where it stands. Enter or leaving it saves, and Escape takes it back. */
export function InlineName({
  value,
  label,
  onSave,
  wraps = false,
}: {
  value: string
  label: string
  /** For a long one, such as a task's title: over as many lines as it needs. */
  wraps?: boolean
  onSave: (name: string) => Promise<Outcome>
}) {
  const [draft, setDraft] = useState<{ from: string; text: string; saved: boolean } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  /** What is typed and not saved yet, for `save`, which can still be busy with what was typed before. */
  const typed = useRef<string | null>(null)
  const asked = useRef(false)
  const saving = useRef(false)
  const id = useId()
  if (draft?.saved && draft.from !== value) setDraft(null)
  const shown = draft?.text ?? value

  async function save() {
    asked.current = true
    if (saving.current) return // it goes on below with what is typed now
    saving.current = true
    while (asked.current && typed.current !== null) {
      asked.current = false
      const text = typed.current
      const outcome = await onSave(text)
      if (typed.current !== text) continue
      if (!outcome.ok) {
        setProblem(outcome.message)
        continue
      }
      typed.current = null
      setProblem(null)
      // Until the new name comes back from the database.
      setDraft((now) => (now && outcome.changed ? { ...now, saved: true } : null))
      if (outcome.changed) announce('Saved')
    }
    asked.current = false
    saving.current = false
  }
  const field = {
    'aria-label': label,
    'aria-invalid': problem ? true : undefined,
    'aria-describedby': problem ? id : undefined,
    value: shown,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = e.target.value.replace(/\s*\n\s*/g, ' ')
      setProblem(null)
      typed.current = text
      setDraft({ from: value, text, saved: false })
    },
    onBlur: () => void save(),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter' && wraps) {
        e.preventDefault()
        void save()
      }
      if (e.key !== 'Escape' || !draft) return
      e.preventDefault()
      typed.current = null
      setDraft(null)
      setProblem(null)
    },
  }
  return (
    <form
      className="inline-name"
      noValidate
      data-unsaved={draft !== null && !draft.saved}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {wraps ? (
        // The text again, unseen, gives the field its height.
        <span className="wrapping" data-text={shown}>
          <textarea rows={1} data-heading {...field} />
        </span>
      ) : (
        <input autoComplete="off" {...field} />
      )}
      {problem && (
        <p id={id} className="ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  )
}

/** The row at the end of a list that adds one more. It stays ready for the next. */
export function AddRow({
  label,
  placeholder,
  button,
  onAdd,
}: {
  label: string
  placeholder: string
  button: string
  onAdd: (name: string) => Promise<Outcome>
}) {
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const id = useId()
  return (
    <form
      className="set-add"
      noValidate
      data-unsaved={name !== ''}
      onSubmit={(e) => {
        e.preventDefault()
        if (saving.current) return
        saving.current = true
        void onAdd(name).then((outcome) => {
          saving.current = false
          field.current?.focus()
          if (!outcome.ok) return setProblem(outcome.message)
          setProblem(null)
          setName((now) => (now === name ? '' : now)) // or the next one is typed already
          announce(`${name.trim()} added`)
        })
      }}
    >
      <div>
        <input
          ref={field}
          className="ui-input"
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? id : undefined}
          placeholder={placeholder}
          autoComplete="off"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setProblem(null)
          }}
        />
        <button type="submit" className="ui-btn ui-btn-default">
          <Icon name="plus" />
          <span className="ui-btn-label">{button}</span>
        </button>
      </div>
      {problem && (
        <p id={id} className="ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  )
}
