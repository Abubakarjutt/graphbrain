import { suggestKey } from '@graphbrain/domain'
import { Button, Dialog, Input, useToast } from '@graphbrain/ui'
import { createContext, use, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Outcome } from '../../data/actions'
import { createProject } from '../../data/projects'
import { useCompany } from '../../lib/company'
import { useActor } from '../../lib/directory'
import { savedText } from '../../lib/draft'
import { useOffline } from '../../lib/online'
import {
  freeKey,
  freshColour,
  keyTaken,
  ownerOfKey,
  projectPath,
  toProject,
  typedKey,
  type Project,
} from '../../lib/projects'
import { FormProblem } from '../AuthPage'
import { ColourField } from './Marks'

/** Opens the dialog, which the shell draws. */
export const NewProjectContext = createContext<() => void>(() => {})
export const useNewProject = () => use(NewProjectContext)

/** Works offline. The new project opens when it is there. */
export function NewProjectDialog({
  projects,
  onClose,
}: {
  /** From the shell, which has read them: the first key and colour offered are free ones. */
  projects: readonly Project[] | undefined
  onClose: () => void
}) {
  const company = useCompany()
  const actor = useActor()
  const offline = useOffline()
  const navigate = useNavigate()
  const toast = useToast()
  const [name, setName] = useState('')
  /** Null while it follows the name. */
  const [ownKey, setOwnKey] = useState<string | null>(null)
  const [ownColour, setColour] = useState<ReturnType<typeof freshColour> | null>(null)
  const [refused, setRefused] = useState<Extract<Outcome, { ok: false }> | null>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const keyField = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const key = ownKey ?? (name.trim() ? freeKey(projects, suggestKey(name)) : '')
  const colour = ownColour ?? freshColour(projects)

  async function create() {
    if (saving.current) return
    saving.current = true
    const owner = name.trim() ? ownerOfKey(projects, key) : undefined
    const outcome: Outcome = owner
      ? { ok: false, message: keyTaken(key, owner), field: 'key' }
      : await createProject(actor, { name, key, colour })
    saving.current = false
    if (!outcome.ok) {
      setRefused(outcome)
      const field = { name: nameField, key: keyField }[outcome.field as string]
      field?.current?.focus()
      return
    }
    onClose()
    void navigate(projectPath(company, { key }), { state: toProject(outcome) })
    toast(savedText(1, offline))
  }

  const errorOf = (field: 'name' | 'key') => (refused?.field === field ? refused.message : undefined)
  return (
    <Dialog
      open
      title="New project"
      initialFocus={nameField}
      onClose={onClose}
      onSubmit={() => void create()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Create project
          </Button>
        </>
      }
    >
      <FormProblem>{refused && !refused.field && refused.message}</FormProblem>
      <Input
        ref={nameField}
        label="Name"
        autoComplete="off"
        value={name}
        error={errorOf('name')}
        onChange={(e) => {
          setName(e.target.value)
          setRefused(null)
        }}
      />
      <Input
        ref={keyField}
        label="Key"
        className="key-input"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        value={key}
        error={errorOf('key')}
        help={key ? `Task numbers start with it: ${key}-1, ${key}-2.` : 'Task numbers start with it. It is suggested from the name.'}
        onChange={(e) => {
          setOwnKey(typedKey(e.target.value))
          setRefused(null)
        }}
      />
      <ColourField value={colour} onChange={setColour} />
      <p>You manage it, and add people in its settings. It starts with the statuses To do, In progress, In review and Done.</p>
    </Dialog>
  )
}
