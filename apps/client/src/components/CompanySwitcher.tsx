import { Icon, MenuItem, Popover } from '@graphbrain/ui'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { companyPath, useCompanies, useCompany } from '../lib/company'
import { useOffline } from '../lib/online'

function Tile({ name }: { name: string }) {
  const letter = [...name.trim()][0]?.toUpperCase() ?? ''
  return (
    <span className={`tile ui-avatar-${2 + (name.length % 3)}`} aria-hidden="true">
      {letter}
    </span>
  )
}

export function CompanySwitcher() {
  const company = useCompany()
  const companies = useCompanies() ?? []
  const offline = useOffline()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="side-row company"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Tile name={company.name} />
        <span className="ui-trunc">{company.name}</span>
        <Icon name="updown" />
      </button>
      <Popover open={open} anchor={anchor} menu label="Companies" onClose={() => setOpen(false)}>
        {companies.map((one) => (
          <MenuItem
            key={one.id}
            media={<Tile name={one.name} />}
            checked={one.id === company.id}
            onSelect={() => navigate(companyPath(one))}
          >
            {one.name}
          </MenuItem>
        ))}
        <hr />
        <MenuItem
          icon={offline ? 'offline' : 'plus'}
          detail={offline ? 'Needs a connection' : undefined}
          unavailable={offline ? "You're offline. Creating a company needs a connection." : undefined}
          onSelect={() => navigate('/new-company')}
        >
          Create a company
        </MenuItem>
      </Popover>
    </>
  )
}
