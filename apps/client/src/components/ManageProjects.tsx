import { Switch, useToast } from '@graphbrain/ui'
import { useState } from 'react'
import { useDataClient } from '../data/client'
import { useCompany } from '../lib/company'
import type { Person } from '../lib/directory'
import { useOffline } from '../lib/online'
import { problemText } from '../lib/problem'
import { FormProblem } from './AuthPage'

/** For admins, about one person: the permission to manage projects. The server switches it, so it needs a connection. */
export function ManageProjects({ person }: { person: Person }) {
  const company = useCompany()
  const { api } = useDataClient()
  const offline = useOffline()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** What the server took, until sync brings it. */
  const [asked, setAsked] = useState<{ from: boolean; to: boolean } | null>(null)
  if (asked && asked.from !== person.managesProjects) setAsked(null)

  async function change(allowed: boolean) {
    setBusy(true)
    setProblem(null)
    setAsked({ from: person.managesProjects, to: allowed })
    try {
      await api.request('PATCH', `/orgs/${company.id}/members/${person.id}/manage-projects`, { allowed })
      toast(allowed ? `${person.name} can manage projects` : `${person.name} can no longer manage projects`)
    } catch (error) {
      setAsked(null)
      setProblem(problemText(error))
    } finally {
      setBusy(false)
    }
  }

  const admin = person.role === 'admin'
  const why = admin
    ? 'Admins can manage every project.'
    : person.role === 'guest'
      ? "Guests can't manage projects."
      : offline
        ? "You're offline. Changing this needs a connection."
        : undefined
  return (
    <section className="manage-projects" aria-label="Projects">
      <Switch
        label="Can manage projects"
        help={why ?? 'They can create projects, and manage those where they are a manager.'}
        checked={admin || (asked ? asked.to : person.managesProjects)}
        unavailable={why}
        busy={busy}
        onChange={(allowed) => void change(allowed)}
      />
      <FormProblem>{problem}</FormProblem>
    </section>
  )
}
