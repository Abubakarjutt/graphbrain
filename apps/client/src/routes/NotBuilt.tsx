import { EmptyState } from '@graphbrain/ui'
import { useParams } from 'react-router'
import { Page } from '../components/Shell'
import { useCompany } from '../lib/company'
import { useRows } from '../lib/rows'

/** Stands in for the pages of Tasks 14 and 15, so that navigation can be used. Delete it then. */
export function NotBuilt({ title }: { title: string }) {
  const { personId = '' } = useParams()
  const person = useRows<{ name: string; title: string | null }>(
    'select id, full_name as name, title from memberships where id = ? and org_id = ?',
    [personId, useCompany().id],
  )?.[0]
  return (
    <Page title={title}>
      <EmptyState title={person?.name ?? `${title} is not built yet`}>
        {person ? (person.title ?? 'No title yet') : 'This page is on its way.'}
      </EmptyState>
    </Page>
  )
}
