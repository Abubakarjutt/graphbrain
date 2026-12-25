import { can } from '@graphbrain/domain'
import { NavLink } from 'react-router'
import { companyPath, useCompany } from '../lib/company'

/** Beside the heading of the settings pages. */
export function SettingsTabs() {
  const company = useCompany()
  return (
    <nav className="tabs" aria-label="Settings">
      {can(company.role, 'org.editSettings') && (
        <NavLink className="tab" to={companyPath(company, '/settings')} end>
          Company
        </NavLink>
      )}
      {can(company.role, 'audit.read') && (
        <NavLink className="tab" to={companyPath(company, '/settings/audit')}>
          Audit log
        </NavLink>
      )}
    </nav>
  )
}
