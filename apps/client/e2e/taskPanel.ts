import { historyRow, snapshotOf } from '@graphbrain/description'
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { sql } from './stack'

export const panel = (page: Page) => page.getByRole('complementary', { name: 'Task' })
export const description = (page: Page) => panel(page).getByRole('textbox', { name: 'Description' })
export const comment = (page: Page) => panel(page).getByRole('textbox', { name: 'Comment', exact: true })

/** A version of the description as it is now, as the server's job makes one now and then. */
export async function keepVersion(taskId: string, authors: string[], at = new Date(Date.now() - 3 * 3600_000)) {
  const rows = await sql<{ data: string }[]>`select data from task_updates where task_id = ${taskId} order by created_at`
  const data = historyRow(rows.map((row) => row.data))
  await sql`insert into description_history (task_id, org_id, project_id, data)
    select id, org_id, project_id, ${data} from tasks where id = ${taskId}
    on conflict (task_id) do update set data = excluded.data`
  await sql`insert into description_versions (id, org_id, project_id, task_id, snapshot, author_membership_ids, at)
    select ${randomUUID()}, org_id, project_id, id, ${Buffer.from(snapshotOf(data))}, ${authors}::uuid[], ${at} from tasks where id = ${taskId}`
}

export const loseText = (taskId: string, text: string, line: string | null, author: string | null) =>
  sql`insert into description_lost_text (org_id, project_id, task_id, text, line, author_membership_id, at)
    select org_id, project_id, id, ${text}, ${line}, ${author}, now() - interval '1 day' from tasks where id = ${taskId}`
