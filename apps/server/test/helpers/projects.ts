import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import type { Person } from './app'
import { withClaims } from './as'
import { sql } from './db'

type Db = Sql | TransactionSql

/** What lies below a project, by project_id. `project_members` belongs to the list of projects. */
export const CONTENT = [
  ...['project_statuses', 'project_labels', 'tasks', 'task_labels', 'task_updates'],
  ...['comments', 'attachments', 'task_events'],
] as const
export const PROJECT_TABLES = ['projects', 'project_members', ...CONTENT, 'notifications'] as const

/** Text that people deleted from descriptions. For the server only. */
export const HISTORY_TABLES = [
  ...['description_history', 'description_versions', 'description_lost_text'],
  'description_clients',
]

export async function insertRow(
  table: string,
  values: Record<string, unknown>,
  db: Db = sql,
): Promise<string> {
  const id = (values.id as string | undefined) ?? randomUUID()
  await db`insert into ${db(table)} ${db({ ...values, id } as Record<string, string>)}`
  return id
}

export const addProjectMember = (
  orgId: string,
  projectId: string,
  person: Person,
  role: 'manager' | 'member' = 'member',
) =>
  insertRow('project_members', {
    org_id: orgId,
    project_id: projectId,
    membership_id: person.membershipId,
    role,
  })

export type TestProject = {
  id: string
  todo: string
  done: string
  label: string
  task: string
  subtask: string
  comment: string
}

/**
 * A project with these people and at least one row in every table. `author` makes the task,
 * comment, file and so on, and `assignee` has the task. The others are told about it.
 */
export async function addProject(
  orgId: string,
  author: Person,
  members: [person: Person, role?: 'manager' | 'member'][],
  assignee: Person | null = null,
): Promise<TestProject> {
  const org_id = orgId
  const project_id = await insertRow('projects', {
    ...{ org_id, name: 'Website', key: 'WEB', colour: 'blue' },
    created_by_membership_id: author.membershipId,
  })
  for (const [person, role] of members) await addProjectMember(orgId, project_id, person, role)
  const below = { org_id, project_id }
  const status = (name: string, category: string, position: string) =>
    insertRow('project_statuses', { ...below, name, category, colour: 'grey', position })
  const todo = await status('To do', 'not_started', 'V')
  const done = await status('Done', 'finished', 'X')
  const label = await insertRow('project_labels', { ...below, name: 'Bug', colour: 'red' })

  const me = author.membershipId
  return withClaims(author.id, async (tx) => {
    const add = (table: string, values: Record<string, unknown>) =>
      insertRow(table, { ...below, ...values }, tx)
    const task = await add('tasks', {
      ...{ title: 'Fix login', status_id: todo, position: 'V', created_by_membership_id: me },
      assignee_membership_id: assignee?.membershipId ?? null,
    })
    const subtask = await add('tasks', {
      ...{ title: 'Part of it', status_id: todo, position: 'W', created_by_membership_id: me },
      parent_id: task,
    })
    const ofTask = { task_id: task }
    await add('task_labels', { ...ofTask, label_id: label })
    await add('task_updates', { ...ofTask, data: 'AAA=', author_membership_id: me })
    const comment = await add('comments', { ...ofTask, author_membership_id: me, body: 'Hello' })
    const file = randomUUID()
    await add('attachments', {
      ...{ ...ofTask, id: file, uploader_membership_id: me, name: 'a.txt', size: 1 },
      ...{ mime_type: 'text/plain', path: `${orgId}/${project_id}/${task}/${file}` },
    })
    return { id: project_id, todo, done, label, task, subtask, comment }
  })
}
