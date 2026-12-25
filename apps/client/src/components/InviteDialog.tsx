import { can, type Role } from '@graphbrain/domain'
import { Button, Dialog, Select, TextArea } from '@graphbrain/ui'
import { useEffect, useRef, useState } from 'react'
import { useDataClient } from '../data/client'
import { ROLE_HELP, ROLE_NAMES, ROLES, useCompany } from '../lib/company'
import type { Directory } from '../lib/directory'
import { problemText } from '../lib/problem'
import { FormProblem } from './AuthPage'
import { OnlineOnly } from './OnlineOnly'
import { INVITING_NEEDS } from './Shell'

export type Sent = { id: string; email: string }
type Props = { directory: Directory; onClose: () => void; onSent: (sent: Sent[]) => void }

const addresses = (text: string) => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map((one) => one.toLowerCase()),
  ),
]

/** Sends invitations by email, so it needs a connection. */
export function InviteDialog({ open, ...props }: Props & { open: boolean }) {
  return open ? <OpenInviteDialog {...props} /> : null
}

function OpenInviteDialog({ directory, onClose, onSent }: Props) {
  const company = useCompany()
  const { api } = useDataClient()
  const [text, setText] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [department, setDepartment] = useState('')
  const [error, setError] = useState<string>()
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Those that went out before one failed. */
  const sent = useRef<Sent[]>([])
  /** Asked for by the person, or because the page is left. What is on its way still goes out. */
  const stop = useRef(false)
  const [stopping, setStopping] = useState(false)
  const left = useRef(false)
  useEffect(() => {
    left.current = stop.current = false
    return () => void (left.current = stop.current = true)
  }, [])
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (error) field.current?.focus()
  }, [error])
  const emails = addresses(text)

  function wrong(): string | undefined {
    if (emails.length === 0) return 'Enter at least one email address.'
    const bad = emails.find((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    if (bad) return `"${bad}" isn't a full email address. Check it and try again.`
    // Who has left can be invited again.
    const taken = emails.find((email) =>
      directory.people.some((p) => p.status !== 'deactivated' && p.email.toLowerCase() === email),
    )
    if (taken) return `${taken} is already in the company or has an open invitation.`
  }

  /** Says what went out, once. */
  function finish() {
    if (left.current) return
    if (sent.current.length > 0) onSent(sent.current)
    else onClose()
  }

  function leave() {
    if (!busy) return finish()
    stop.current = true
    setStopping(true)
  }

  async function send() {
    if (busy) return
    setProblem(null)
    const mistake = wrong()
    setError(mistake)
    if (mistake) return field.current?.focus()
    setBusy(true)
    setStopping(false)
    stop.current = false
    let rest = emails
    try {
      for (const email of emails) {
        if (stop.current) break
        const { id } = await api.request<{ id: string }>('POST', `/orgs/${company.id}/invitations`, {
          email,
          role,
          ...(department ? { departmentId: department } : {}),
        })
        sent.current.push({ id, email })
        rest = rest.filter((other) => other !== email)
      }
      finish()
    } catch (failure) {
      // Only those that did not go out stay in the field.
      setText(rest.join(', '))
      const done = emails.length - rest.length
      setProblem(`${done ? `${done} sent. ` : ''}${rest[0]}: ${problemText(failure)}`)
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      title="Invite people"
      initialFocus={field}
      onClose={leave}
      onSubmit={() => void send()}
      footer={
        <>
          <Button variant="quiet" busy={stopping && busy} onClick={leave}>
            {busy ? (stopping ? 'Stopping…' : 'Stop') : sent.current.length > 0 ? 'Done' : 'Cancel'}
          </Button>
          <OnlineOnly reason={INVITING_NEEDS}>
            <Button type="submit" variant="primary" tip="Send (⌘↩)" busy={busy}>
              {busy ? 'Sending…' : emails.length > 1 ? `Send ${emails.length} invitations` : 'Send invitation'}
            </Button>
          </OnlineOnly>
        </>
      }
    >
      <p>They get an email with a link to join {company.name}. The link works for 7 days.</p>
      <FormProblem>{problem}</FormProblem>
      <TextArea
        ref={field}
        label="Email addresses"
        help="Separate several addresses with commas or new lines."
        placeholder="name@company.com, name@company.com"
        rows={2}
        spellCheck={false}
        value={text}
        error={error}
        onChange={(e) => {
          setText(e.target.value)
          setError(undefined)
        }}
      />
      <div className="two">
        <Select label="Role" help={ROLE_HELP[role]} value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.filter((one) => can(company.role, 'people.invite', { role: one })).map((one) => (
            <option key={one} value={one}>
              {ROLE_NAMES[one]}
            </option>
          ))}
        </Select>
        <Select label="Department" value={department} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">Choose later</option>
          {directory.departments.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </div>
    </Dialog>
  )
}
