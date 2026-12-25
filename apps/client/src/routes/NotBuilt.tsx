import { EmptyState } from '@graphbrain/ui'
import { Page } from '../components/Shell'

/** Stands in for the Settings of Task 15, so that navigation can be used. Delete it then. */
export const NotBuilt = ({ title }: { title: string }) => (
  <Page title={title}>
    <EmptyState title={`${title} is not built yet`}>This page is on its way.</EmptyState>
  </Page>
)
