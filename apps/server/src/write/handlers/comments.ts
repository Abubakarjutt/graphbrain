import { canDeleteComment } from '@graphbrain/domain'
import { z } from 'zod'
import {
  activeOnProject,
  findRow,
  liveTask,
  nullableTime,
  readFields,
  Rejection,
  requireRow,
  text,
  uuid,
  type Handler,
  type WriteContext,
} from '../handler'

/** Ids of memberships, as a list or, from a device, as its JSON. */
const mentionList = z
  .union([
    z.array(z.unknown()),
    z.string().transform((value, ctx) => {
      try {
        const list: unknown = JSON.parse(value)
        if (Array.isArray(list)) return list as unknown[]
      } catch {
        // Reported below.
      }
      ctx.addIssue({ code: 'custom', message: 'Not a list.' })
      return z.NEVER
    }),
  ])
  .transform((list) => list.filter((id) => typeof id === 'string').map((id) => id.toLowerCase()))

const shape = {
  org_id: uuid,
  project_id: uuid,
  task_id: uuid,
  author_membership_id: uuid,
  body: text,
  mentions: mentionList,
}
const putFields = z.strictObject({ ...shape, mentions: mentionList.default([]) })
// Devices set both times for themselves. The server uses its own.
const patchFields = z
  .strictObject({ ...shape, edited_at: nullableTime, deleted_at: nullableTime })
  .partial()

const FIXED = ['org_id', 'project_id', 'task_id', 'author_membership_id'] as const
type Row = Record<(typeof FIXED)[number], string> & {
  body: string
  mentions: string[]
  deleted_at: Date | null
}
const COLUMNS = [...FIXED, 'body', 'mentions', 'deleted_at'] as const

export const comments: Handler = async (ctx, op) => {
  if (op.op === 'DELETE') return change(ctx, op.id, { deleted_at: new Date() })
  if (op.op === 'PATCH') return change(ctx, op.id, readFields(op, patchFields))
  const values = readFields(op, putFields)
  if (await findRow<Row>(ctx, 'comments', op.id, [...COLUMNS])) return change(ctx, op.id, values)
  await create(ctx, op.id, values)
}

async function create(ctx: WriteContext, id: string, values: z.infer<typeof putFields>) {
  const { task, actor } = await liveTask(ctx, values.task_id)
  if (values.org_id !== task.org_id || values.project_id !== task.project_id) {
    throw new Rejection('not_found')
  }
  if (values.author_membership_id !== actor.membershipId) throw new Rejection('forbidden')
  requireText(values.body)
  const mentions = await mentionable(ctx, task.project_id, values.mentions)
  await ctx.tx`insert into comments ${ctx.tx({ id, ...values, mentions: ctx.tx.json(mentions) })}`
}

async function change(ctx: WriteContext, id: string, values: z.infer<typeof patchFields>) {
  const { tx } = ctx
  const row = await requireRow<Row>(ctx, 'comments', id, [...COLUMNS])
  const { actor } = await liveTask(ctx, row.task_id)
  if (FIXED.some((field) => values[field] !== undefined && values[field] !== row[field])) {
    throw new Rejection('invalid')
  }

  if (values.deleted_at) {
    // Two people deleted it: the first moment stays.
    if (row.deleted_at) return
    if (!canDeleteComment(actor, row.author_membership_id)) throw new Rejection('forbidden')
    // In one step: a deleted comment never has text, and managers may write nothing else.
    await tx`update comments set deleted_at = now(), body = '', mentions = '[]' where id = ${id}`
    return
  }
  if (row.deleted_at) throw new Rejection('not_found')

  if (row.author_membership_id !== actor.membershipId) throw new Rejection('forbidden')
  const { body = row.body } = values
  requireText(body)
  const mentions = values.mentions
    ? await mentionable(ctx, row.project_id, values.mentions)
    : row.mentions
  const edited = body !== row.body
  if (!edited && JSON.stringify(mentions) === JSON.stringify(row.mentions)) return
  await tx`update comments set body = ${body}, mentions = ${tx.json(mentions)}
    ${edited ? tx`, edited_at = now()` : tx``} where id = ${id}`
}

function requireText(body: string) {
  if (!body.trim()) throw new Rejection('invalid')
}

/** Of these people the ones who can be mentioned, each once, as many as fit in the column. */
async function mentionable(ctx: WriteContext, projectId: string, ids: string[]) {
  const people = new Set(await activeOnProject(ctx, projectId))
  return [...new Set(ids)].filter((id) => people.has(id)).slice(0, 1000)
}
