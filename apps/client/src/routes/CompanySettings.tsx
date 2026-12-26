import { Button, Input, Select, useToast } from '@graphbrain/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AboutChanges } from '../components/ChangeLists'
import { SettingsTabs } from '../components/SettingsTabs'
import { Page } from '../components/Shell'
import { updateCompany } from '../data/actions'
import { useChanges, type Change } from '../lib/changes'
import { useCompany } from '../lib/company'
import { currencies } from '../lib/currencies'
import { useActor } from '../lib/directory'
import { savedText } from '../lib/draft'
import { useOffline } from '../lib/online'
import { timezoneLabel, timezones } from '../lib/timezones'

const FIELDS = ['name', 'timezone', 'currency'] as const
type Values = Partial<Record<(typeof FIELDS)[number], string>>

/** The company's name, time zone and currency. For admins, also offline. */
export function CompanySettings() {
  const company = useCompany()
  const actor = useActor()
  const offline = useOffline()
  const toast = useToast()
  const { queued, refusals } = useChanges()
  // Only what was typed, so that the other fields follow what syncs meanwhile.
  const [typed, setTyped] = useState<Values>({})
  const [errors, setErrors] = useState<Values>({})
  const saving = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [errors])
  const zones = useMemo(() => timezones(company.timezone), [company.timezone])
  const money = useMemo(() => currencies(company.currency), [company.currency])
  const about = (change: Change) => change.companyId === company.id
  const changed = FIELDS.some((field) => typed[field] !== undefined && typed[field] !== company[field])

  const field = (name: keyof Values) => ({
    value: typed[name] ?? company[name],
    error: errors[name],
    onChange: (e: { target: { value: string } }) => {
      setTyped({ ...typed, [name]: e.target.value })
      setErrors({ ...errors, [name]: undefined })
    },
  })

  /** Each field on its own, so that one that is refused does not hold back the others. */
  async function save() {
    if (saving.current) return
    saving.current = true
    try {
      const wrong: Values = {}
      let count = 0
      for (const name of FIELDS) {
        const value = typed[name]
        if (value === undefined) continue
        const outcome = await updateCompany(actor, { [name]: value })
        if (!outcome.ok) wrong[name] = outcome.message
        else {
          if (outcome.changed) count += 1
          // Not what was typed while this was saved.
          setTyped((now) => (now[name] === value ? { ...now, [name]: undefined } : now))
        }
      }
      setErrors(wrong)
      if (Object.keys(wrong).length === 0) toast(savedText(count, offline))
    } finally {
      saving.current = false
    }
  }

  return (
    <Page title="Settings" actions={<SettingsTabs />}>
      <div className="settings">
        <AboutChanges pending={queued.some(about)} refusals={refusals} about={about} />
        <form
          ref={form}
          noValidate
          aria-label="Company"
          data-unsaved={changed} // it stays on the page: see inUse in lib/update.ts
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Input label="Company name" autoComplete="off" {...field('name')} />
          <Input
            label="Web address"
            value={`/c/${company.slug}`}
            readOnly
            help="It is part of every link to this company, so it cannot be changed."
          />
          <div className="two">
            <Select label="Time zone" {...field('timezone')}>
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {timezoneLabel(zone)}
                </option>
              ))}
            </Select>
            <Select label="Currency" {...field('currency')}>
              {money.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name} ({code})
                </option>
              ))}
            </Select>
          </div>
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
      </div>
    </Page>
  )
}
