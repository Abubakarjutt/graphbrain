import { Button, Input, useToast } from '@graphbrain/ui'
import { useEffect, useRef, useState } from 'react'
import { updateProject, type Colour } from '../../data/projects'
import { useActor } from '../../lib/directory'
import { savedText } from '../../lib/draft'
import { useOffline } from '../../lib/online'
import { COLOUR_NAMES, keyTaken, ownerOfKey, typedKey, useProject, useProjects } from '../../lib/projects'
import { ColourField, Swatch } from './Marks'

const FIELDS = ['name', 'key', 'colour'] as const
type Field = (typeof FIELDS)[number]
type Values = { name: string; key: string; colour: Colour }

export function DetailsSection() {
  const { project, archived } = useProject()
  if (!archived) return <DetailsForm />
  return (
    <dl className="facts">
      <dt>Name</dt>
      <dd>{project.name}</dd>
      <dt>Key</dt>
      <dd>{project.key}</dd>
      <dt>Colour</dt>
      <dd className="set-colour">
        <Swatch colour={project.colour} /> {COLOUR_NAMES[project.colour]}
      </dd>
    </dl>
  )
}

function DetailsForm() {
  const { project } = useProject()
  const projects = useProjects()
  const actor = useActor()
  const offline = useOffline()
  const toast = useToast()
  // Only what was changed here, so that the other fields follow what syncs meanwhile.
  const [typed, setTyped] = useState<Partial<Values>>({})
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const saving = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [errors])
  const now: Values = { name: project.name, key: project.key, colour: project.colour, ...typed }
  const changed = FIELDS.some((field) => now[field] !== project[field])

  function set<F extends Field>(field: F, value: Values[F]) {
    setTyped((old) => ({ ...old, [field]: value }))
    if (errors[field]) setErrors({ ...errors, [field]: undefined })
  }

  /** Each field on its own, so that one that is refused does not hold back the others. */
  async function save() {
    if (saving.current) return
    saving.current = true
    try {
      const wrong: typeof errors = {}
      let count = 0
      for (const field of FIELDS) {
        const value = now[field]
        if (value === project[field]) continue
        const owner = field === 'key' && ownerOfKey(projects, value, project.id)
        const outcome = owner
          ? ({ ok: false, message: keyTaken(value, owner) } as const)
          : await updateProject(actor, { id: project.id, [field]: value })
        if (!outcome.ok) wrong[field] = outcome.message
        else {
          if (outcome.changed) count += 1
          // Not what was typed while this was saved.
          setTyped((old) => {
            const { [field]: last, ...rest } = old
            return last === value ? rest : old
          })
        }
      }
      setErrors(wrong)
      if (Object.keys(wrong).length === 0) toast(savedText(count, offline))
    } finally {
      saving.current = false
    }
  }

  return (
    <form
      ref={form}
      noValidate
      aria-label="Details"
      data-unsaved={changed}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <Input label="Name" autoComplete="off" value={now.name} error={errors.name} onChange={(e) => set('name', e.target.value)} />
      <Input
        label="Key"
        className="key-input"
        autoComplete="off"
        spellCheck={false}
        value={now.key}
        error={errors.key}
        help={
          now.key === project.key
            ? `Task numbers start with it, such as ${project.key}-12.`
            : `Every task number changes with it: ${project.key}-12 becomes ${now.key || '…'}-12. Links with the old key stop working.`
        }
        onChange={(e) => set('key', typedKey(e.target.value))}
      />
      <ColourField value={now.colour} onChange={(colour) => set('colour', colour)} />
      <div className="settings-actions">
        <Button type="submit" variant="primary">
          Save
        </Button>
        {changed && (
          <Button
            variant="quiet"
            onClick={() => {
              setTyped({})
              setErrors({})
              form.current?.querySelector('input')?.focus() // this button goes away
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}
