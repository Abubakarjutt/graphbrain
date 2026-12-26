import { announce, Dialog, EmptyState, Icon, IconButton, type IconName } from '@graphbrain/ui'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { companyPath, useCompany } from '../lib/company'
import { useRows } from '../lib/rows'
import { useSingleKeys } from '../lib/settings'
import { PersonAvatar } from './PersonAvatar'

export type Command = {
  label: string
  icon: IconName
  shortcut?: string
  /** Why it cannot be used now. */
  unavailable?: string
  run: () => void
}

type Person = {
  id: string
  photo: string | null
  name: string
  title: string | null
  email: string
  departments: string | null
}
type Option = { key: string; label: string; photo?: string | null; icon?: IconName; shortcut?: string; unavailable?: string; meta?: string; run: () => void }

const PEOPLE = `select m.id, coalesce(p.full_name, m.full_name) as name, m.title, m.email,
    case when p.id is null then m.avatar_path else p.avatar_path end as photo,
    (select group_concat(d.name, ' ') from department_members dm
      join departments d on d.id = dm.department_id
      where dm.membership_id = m.id and d.archived_at is null) as departments
  from memberships m left join profiles p on p.id = m.user_id
  where m.org_id = ? and m.status = 'active'
  order by name collate nocase`

/** Without case and accents, so that "dragan" finds "Drăgan". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function CommandPalette(props: {
  open: boolean
  onClose: () => void
  commands: Command[]
  places: Command[]
}) {
  return props.open ? <OpenPalette {...props} /> : null
}

function OpenPalette({
  onClose,
  commands,
  places,
}: {
  onClose: () => void
  commands: Command[]
  places: Command[]
}) {
  const company = useCompany()
  const navigate = useNavigate()
  const people = useRows<Person>(PEOPLE, [company.id])
  const [singleKeys] = useSingleKeys()
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const byPointer = useRef(false)
  const id = useId()

  const searchable = useMemo(
    () =>
      people?.map((person) => ({
        person,
        name: fold(person.name),
        text: fold([person.name, person.title, person.email, person.departments].join(' ')),
      })) ?? [],
    [people],
  )
  const q = fold(query.trim())
  const words = q.split(/\s+/)
  const matches = (text: string) => words.every((word) => text.includes(word))
  const asOptions = (list: Command[]): Option[] =>
    list.filter(({ label }) => matches(fold(label))).map((one) => ({ key: one.label, ...one }))
  const found = searchable.filter(({ text }) => matches(text))
  const first = q ? found.filter(({ name }) => name.startsWith(q)) : []
  const persons = [...first, ...found.filter((one) => !first.includes(one))]
    .slice(0, q ? 8 : 4)
    .map(
      ({ person }): Option => ({
        key: person.id,
        label: person.name,
        photo: person.photo,
        meta: person.title ?? undefined,
        run: () => navigate(companyPath(company, `/people/${person.id}`)),
      }),
    )
  const [actions, goTo] = [asOptions(commands), asOptions(places)]
  const groups: [string, Option[]][] = q
    ? [['People', persons], ['Commands', actions], ['Go to', goTo]]
    : [['Commands', actions], ['Go to', goTo], ['People', persons]]
  const options = groups.flatMap(([, group]) => group)
  const current = Math.min(chosen, options.length - 1)

  useLayoutEffect(() => {
    if (byPointer.current) return // it is where the pointer is, so it can be seen
    if (current <= 0) list.current!.scrollTop = 0
    else document.getElementById(`${id}-${current}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, current, q])

  function run(option: Option | undefined) {
    if (!option) return
    if (option.unavailable) return announce(option.unavailable)
    onClose()
    option.run()
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      byPointer.current = false
      const n = options.length
      if (n) setChosen((current + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(options[current])
    } else if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <Dialog
      open
      title="Search and commands"
      className="palette"
      initialFocus={input}
      onClose={onClose}
      header={
        <div className="palette-head">
          <Icon name="search" />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={options.length ? `${id}-${current}` : undefined}
            aria-label="Search people and commands"
            placeholder="Search people or type a command"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              byPointer.current = false
              setQuery(e.target.value)
              setChosen(0)
            }}
            onKeyDown={onKeyDown}
          />
          <IconButton icon="x" label="Close" tip="Close (Esc)" onClick={onClose} />
        </div>
      }
    >
      <div ref={list} id={`${id}-list`} role="listbox" aria-label="Results" className="palette-list">
        {groups.map(
          ([name, group]) =>
            group.length > 0 && (
              <div key={name} role="group" aria-label={name}>
                <div className="palette-group" aria-hidden="true">
                  {name}
                </div>
                {group.map((option) => {
                  const at = options.indexOf(option)
                  return (
                    <div
                      key={option.key}
                      id={`${id}-${at}`}
                      role="option"
                      aria-selected={at === current}
                      aria-disabled={option.unavailable ? true : undefined}
                      className="palette-option"
                      onPointerMove={() => {
                        byPointer.current = true
                        if (at !== current) setChosen(at)
                      }}
                      onPointerDown={(e) => e.preventDefault()} // the text field keeps focus
                      onClick={() => run(option)}
                    >
                      {option.icon ? (
                        <Icon name={option.unavailable ? 'offline' : option.icon} />
                      ) : (
                        <PersonAvatar name={option.label} path={option.photo ?? null} />
                      )}
                      <span className="ui-trunc">{option.label}</span>
                      {option.unavailable ? (
                        <span className="palette-meta">Needs a connection</span>
                      ) : option.shortcut && singleKeys ? (
                        <span className="palette-meta">
                          <kbd>{option.shortcut}</kbd>
                        </span>
                      ) : (
                        option.meta && <span className="palette-meta ui-trunc">{option.meta}</span>
                      )}
                    </div>
                  )
                })}
              </div>
            ),
        )}
      </div>
      {options.length === 0 && people && (
        <EmptyState title="Nothing found">Try a name, a title or a department.</EmptyState>
      )}
      <div className="palette-foot" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Move
        </span>
        <span>
          <kbd>↩</kbd> Open
        </span>
        <span>
          <kbd>esc</kbd> Close
        </span>
      </div>
    </Dialog>
  )
}
