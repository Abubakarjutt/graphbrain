import { Incoming, mentionsIn, type StoredRow } from '@graphbrain/description'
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

/** As many as fit in the column. */
const MAX_TOLD = 1000

/**
 * Descriptions are only ever added to. The server merges the rows. People may not write these rows or
 * who is mentioned by themselves, so the owner does it here, after all checks.
 */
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

  const fit = (await incoming(ctx, values)).take(values.data, actor.membershipId)
  if (fit === 'known') return
  if (fit === 'invalid') throw new Rejection('invalid')
  // Devices send their rows in order and get everybody else's from here, so the one that is
  // missing was refused.
  if (fit === 'misses') throw new Rejection('earlier_refused')

  await ctx.asOwner(() => ctx.tx`insert into task_updates ${ctx.tx({ id: op.id, ...values })}`)
  await tell(ctx, values, access)
}

// Loaded once per transaction, however many rows it brings. A refusal ends the transaction.
const loaded = new WeakMap<WriteContext, Map<string, Incoming>>()

async function incoming(ctx: WriteContext, { org_id, project_id, task_id }: Row): Promise<Incoming> {
  let descriptions = loaded.get(ctx)
  if (!descriptions) loaded.set(ctx, (descriptions = new Map()))
  let description = descriptions.get(task_id)
  if (!description) {
    const rows = await ctx.tx<StoredRow[]>`
      select data, author_membership_id as author from task_updates
      where org_id = ${org_id} and project_id = ${project_id} and task_id = ${task_id}
      order by created_at, id`
    // The row that the server compacted no longer says whose client ids are in it.
    const owners = await ctx.asOwner(
      () => ctx.tx<{ client: string; owner: string }[]>`
        select client_id as client, membership_id as owner from description_clients
        where org_id = ${org_id} and project_id = ${project_id} and task_id = ${task_id}`,
    )
    description = new Incoming(rows, owners.map(({ client, owner }) => [Number(client), owner]))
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
  // Once the list is full nobody else is told. The text is stored all the same.
  const added = newlyMentioned(row!.told, mentioned, people).slice(0, Math.max(0, MAX_TOLD - row!.told.length))
  if (added.length === 0) return
  await ctx.asOwner(
    () => tx`update tasks set description_mentions = description_mentions || ${tx.json(added)}
      where id = ${id}`,
  )
}
