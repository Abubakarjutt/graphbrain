import { Incoming, mentionsIn } from '@graphbrain/description'
import { newlyMentioned } from '@graphbrain/domain'
import { z } from 'zod'
import {
  activeOnProject,
  findRow,
  liveTask,
  readFields,
  Rejection,
  text,
  uuid,
  type Handler,
  type TaskAccess,
  type WriteContext,
} from '../handler'

/** 256 KiB as base64. The database checks it again. */
const MAX_DATA = 349_528

const fields = z.strictObject({
  org_id: uuid,
  project_id: uuid,
  task_id: uuid,
  author_membership_id: uuid,
  data: text.max(MAX_DATA),
})
type Row = z.infer<typeof fields>
const COLUMNS = Object.keys(fields.shape) as (keyof Row)[]

/** Descriptions are only ever added to. The server merges the rows. */
export const taskUpdates: Handler = async (ctx, op) => {
  if (op.op !== 'PUT') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  const stored = await findRow<Row>(ctx, 'task_updates', op.id, COLUMNS)
  if (stored) {
    if (COLUMNS.some((field) => values[field] !== stored[field])) throw new Rejection('invalid')
    return
  }

  const access = await liveTask(ctx, values.task_id)
  const { task, actor, rights } = access
  if (values.org_id !== task.org_id || values.project_id !== task.project_id) {
    throw new Rejection('not_found')
  }
  if (values.author_membership_id !== actor.membershipId) throw new Rejection('forbidden')
  if (!rights.editText) throw new Rejection('forbidden')

  const fit = (await incoming(ctx, values)).take(values.data)
  if (fit === 'invalid') throw new Rejection('invalid')
  // Devices send their rows in order and get everybody else's from here, so the one that is
  // missing was refused.
  if (fit === 'misses') throw new Rejection('earlier_refused')

  await ctx.tx`insert into task_updates ${ctx.tx({ id: op.id, ...values })}`
  await tell(ctx, values, access)
}

// Loaded once per transaction, however many rows it brings. A refusal ends the transaction.
const loaded = new WeakMap<WriteContext, Map<string, Incoming>>()

async function incoming(ctx: WriteContext, { org_id, project_id, task_id }: Row): Promise<Incoming> {
  let descriptions = loaded.get(ctx)
  if (!descriptions) loaded.set(ctx, (descriptions = new Map()))
  let description = descriptions.get(task_id)
  if (!description) {
    const rows = await ctx.tx<{ data: string }[]>`select data from task_updates
      where org_id = ${org_id} and project_id = ${project_id} and task_id = ${task_id}`
    description = new Incoming(rows.map((row) => row.data))
    descriptions.set(task_id, description)
  }
  return description
}

/** A trigger tells the people who are added here, and nobody is ever taken out. */
async function tell(ctx: WriteContext, { data, task_id: id }: Row, { task, actor }: TaskAccess) {
  const { tx } = ctx
  const mentioned = mentionsIn(data)
  if (mentioned.length === 0) return
  // Nobody hears of their own mention, so that must not count as told when somebody else makes one.
  const people = (await activeOnProject(ctx, task.project_id)).filter((one) => one !== actor.membershipId)
  const [row] = await tx<{ told: string[] }[]>`
    select description_mentions as told from tasks where id = ${id}`
  const added = newlyMentioned(row!.told, mentioned, people)
  if (added.length === 0) return
  await tx`update tasks set description_mentions = description_mentions || ${tx.json(added)}
    where id = ${id}`
}
