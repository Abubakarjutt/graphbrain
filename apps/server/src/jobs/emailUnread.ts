import type { Sql } from 'postgres'
import { plainLine, type Mail, type SendMail } from '../mail'

const MINUTE_MS = 60_000
const UNREAD_FOR_MS = 30 * MINUTE_MS
/** Older notifications are not in the inbox any more, so they are not mailed either. */
const INBOX_MS = 90 * 24 * 60 * MINUTE_MS
const EVERY_MS = 5 * MINUTE_MS

const REASONS = {
  assigned: 'Assigned to you',
  mention: 'You were mentioned',
  comment: 'New comment',
  status: 'Status changed',
  added: 'You were added to this project',
  unassigned: 'Nobody has this task now',
  no_manager: 'This project has no manager',
}

type Row = {
  id: string
  type: keyof typeof REASONS
  email: string
  orgId: string
  orgName: string
  slug: string
  projectName: string
  key: string
  taskId: string | null
  number: number | null
  title: string | null
}

/**
 * The notifications to mail now: unread for 30 minutes, not mailed, and about something the
 * person can still open. Ordered so that a company, then a project, stay together.
 */
const due = (sql: Sql, now: Date) => sql`
  from notifications n
  join profiles u on u.id = n.user_id
  join memberships m on m.org_id = n.org_id and m.user_id = n.user_id
  join orgs o on o.id = n.org_id
  join projects p on p.id = n.project_id
  left join tasks t on t.id = n.task_id
  left join comments c on c.id = n.comment_id
  where n.read_at is null and n.emailed_at is null
    and n.created_at <= ${new Date(now.getTime() - UNREAD_FOR_MS)}
    and n.created_at > ${new Date(now.getTime() - INBOX_MS)}
    and u.email_notifications
    and private.sees_project(m.id, n.project_id)
    and t.deleted_at is null and c.deleted_at is null`

/** One summary of these rows, with titles and links only: no comment text, nothing of a history. */
function summary(rows: Row[], appUrl: string): Mail {
  // One entry for each task, or for the project itself, however much happened there.
  const items = new Map<string, { first: Row; reasons: Set<string> }>()
  for (const row of rows) {
    const id = `${row.orgId} ${row.key} ${row.taskId}`
    const item = items.get(id) ?? { first: row, reasons: new Set<string>() }
    item.reasons.add(REASONS[row.type])
    items.set(id, item)
  }

  const lines: string[] = []
  let company = ''
  let project = ''
  for (const { first, reasons } of items.values()) {
    const { orgId, key, slug, taskId } = first
    if (orgId !== company) {
      company = orgId
      project = ''
      lines.push(`== ${plainLine(first.orgName, 'A company')} ==`, '')
    }
    if (key !== project) {
      project = key
      lines.push(plainLine(first.projectName, 'Untitled project'), '')
    }
    const url = `${appUrl}/c/${slug}/p/${key}`
    if (taskId) {
      lines.push(`${key}-${first.number} ${plainLine(first.title!, 'Untitled task')}`)
    }
    // Always in the same order: rows of one moment come in any order.
    const why = Object.values(REASONS).filter((reason) => reasons.has(reason))
    lines.push(`  ${why.join(', ')}`, `  ${taskId ? `${url}/${taskId}` : url}`, '')
  }

  const count = items.size === 1 ? '1 unread item' : `${items.size} unread items`
  return {
    to: rows[0]!.email,
    subject: `${count} on Graphbrain`,
    text: [
      `You have ${count} on Graphbrain.`,
      '',
      ...lines,
      'You can switch these emails off in your Graphbrain settings.',
      '',
    ].join('\n'),
  }
}

/** Mails each person one summary of what they have not read. */
export async function emailUnread(
  sql: Sql,
  sendMail: SendMail,
  appUrl: string,
  now: Date,
): Promise<void> {
  const people = await sql<{ userId: string }[]>`select distinct n.user_id as "userId" ${due(sql, now)}`
  for (const { userId } of people) {
    // Asked again for each person, because sending to the others takes time.
    const rows = await sql<Row[]>`
      select n.id, n.type, u.email, n.org_id as "orgId", o.name as "orgName", o.slug,
        p.name as "projectName", p.key, n.task_id as "taskId", t.number, t.title
      ${due(sql, now)} and n.user_id = ${userId}
      order by o.name, o.id, p.name, p.id, n.created_at, n.id`
    if (rows.length === 0) continue
    try {
      await sendMail(summary(rows, appUrl))
    } catch (error) {
      // They stay unmailed, so the next run tries again.
      console.error(`Cannot mail unread notifications to user ${userId}:`, error)
      continue
    }
    await sql`update notifications set emailed_at = ${now} where id in ${sql(rows.map((r) => r.id))}`
  }
}

/** Runs it now and then every 5 minutes, until the returned function is called. */
export function startEmailUnread(
  sql: Sql,
  sendMail: SendMail,
  appUrl: string,
  job: typeof emailUnread = emailUnread,
): () => void {
  let running = false
  const run = async () => {
    // A slow mail server must not make two runs send the same mail.
    if (running) return
    running = true
    try {
      await job(sql, sendMail, appUrl, new Date())
    } catch (error) {
      console.error('Mailing unread notifications failed.', error)
    } finally {
      running = false
    }
  }
  void run()
  const timer = setInterval(() => void run(), EVERY_MS)
  return () => clearInterval(timer)
}
