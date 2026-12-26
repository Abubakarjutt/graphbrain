// 300 people, 200 projects, 20,000 tasks on the test stack: what a device gets, and what it must not.
// Run it with ../stack.sh, which adds the tables and streams it needs and removes them again.
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { column, PowerSyncDatabase, Schema, Table } from '@powersync/node'
import { addMember } from '../../../apps/server/test/helpers/app.ts'
import { createOrg, createUser, sql, uniqueEmail } from '../../../apps/server/test/helpers/db.ts'
import { checkpointCounts } from '../../../apps/server/test/helpers/syncClient.ts'
import { TEST_POWERSYNC } from '../../../apps/server/test/helpers/target.ts'

const PEOPLE = 300, PROJECTS = 200, TASKS_EACH = 100, MINE = 50
const LIMIT = 1000, FIRST_SYNC_MS = 30_000, WEEK = 7 * 24 * 3600
const CONTENT = ['spike_project_statuses', 'spike_tasks', 'spike_task_updates', 'spike_comments', 'spike_task_events']

const { text, integer } = column
const below = { org_id: text, project_id: text }
const schema = new Schema({
  memberships: new Table({ org_id: text, user_id: text, role: text, full_name: text }),
  spike_projects: new Table({ org_id: text, name: text, key: text, archived_at: text }),
  spike_project_members: new Table({ ...below, membership_id: text }),
  spike_project_statuses: new Table({ ...below, name: text }),
  spike_tasks: new Table({ ...below, number: integer, title: text, status_id: text }),
  spike_task_updates: new Table({ ...below, task_id: text, data: text }),
  spike_comments: new Table({ ...below, task_id: text, body: text }),
  spike_task_events: new Table({ ...below, task_id: text, field: text }),
})

const results = { cases: [] }
async function check(name, fn) {
  try {
    const detail = await fn()
    results.cases.push({ name, pass: true, detail })
    console.log(`PASS ${name}`, detail ?? '')
  } catch (e) {
    results.cases.push({ name, pass: false, error: e.message })
    console.log(`FAIL ${name}: ${e.message}`)
  }
}
const must = (ok, message) => { if (!ok) throw new Error(message) }
const same = (got, want, what) => must(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const directory = await mkdtemp(join(tmpdir(), 'scale-'))
const devices = []

class Device {
  file = `${randomUUID()}.db`
  constructor(user) { this.user = user; devices.push(this); this.open() }
  open() {
    this.db = new PowerSyncDatabase({ schema, database: { dbFilename: this.file, dbLocation: directory, readWorkerCount: 1 } })
  }
  connect() {
    return this.db.connect({
      powerSyncEndpoint: TEST_POWERSYNC.url,
      authenticator: { resolveCredentials: async () => this.user.token },
      upload: async () => {},
      checkpointMode: 'requests',
      retryDelayMs: 500,
    })
  }
  /** Everything committed in Postgres before this call is on the device, or gone from it. */
  async sync(ms = 60_000) {
    const end = Date.now() + ms
    for (;;) {
      try {
        return await (await this.db.requestCheckpoint()).waitForSync({ signal: AbortSignal.timeout(Math.max(1, end - Date.now())) })
      } catch (e) {
        // A new subscription makes the client reconnect, which ends a wait that is under way and
        // refuses one that starts meanwhile. A connection that stays broken still fails, at `end`.
        if (Date.now() >= end || !/before retry|No iteration is active/.test(e.message)) throw e
        this.waitsEnded++
        await sleep(100)
      }
    }
  }
  waitsEnded = 0
  held = [] // the SDK warns about subscriptions nobody holds, and may drop them
  async subscribe(stream, parameters, options) {
    const subscription = await this.db.syncStream(stream, parameters).subscribe(options)
    this.held.push(subscription)
    return subscription
  }
  async count(table, projectId) {
    const where = projectId ? ' where project_id = ?' : ''
    return (await this.db.get(`select count(*) as n from ${table}${where}`, projectId ? [projectId] : [])).n
  }
  async content(projectId) {
    const counts = {}
    for (const table of CONTENT) counts[table] = await this.count(table, projectId)
    return counts
  }
  /** Rows as the service sent them, whatever the schema above says. */
  async received(projectId) {
    return (await this.db.get("select count(*) as n from ps_oplog where data is not null and instr(data, ?) > 0", [projectId])).n
  }
  async close() { await this.db.close() }
}
async function deviceOf(user) {
  const device = new Device(user)
  await device.connect()
  await device.sync()
  return device
}
/** What Postgres says a device with this project's content has. */
async function expected(projectId) {
  const counts = {}
  for (const table of CONTENT) {
    const [row] = await sql`select count(*)::int as n from ${sql(table)} where project_id = ${projectId}
      ${table === 'spike_task_events' ? sql`and synced` : sql``}`
    counts[table] = row.n
  }
  return counts
}
const NOTHING = Object.fromEntries(CONTENT.map((table) => [table, 0]))

let org, admin, member, busy, guest, colleague, otherAdmin
const projects = []
const join_ = (projectId, person) => sql`insert into spike_project_members (id, org_id, project_id, membership_id)
  values (${randomUUID()}, ${org}, ${projectId}, ${person.membershipId})`

async function seed() {
  admin = await createUser(uniqueEmail('scale-admin'))
  const created = await createOrg(admin.id)
  org = created.orgId; admin.membershipId = created.membershipId
  member = await addMember(org, 'member') // in the first 50
  busy = await addMember(org, 'member') // in all 200
  guest = await addMember(org, 'guest') // in two
  colleague = await addMember(org, 'member') // in none
  otherAdmin = await createUser(uniqueEmail('scale-other')) // of another company
  await createOrg(otherAdmin.id)

  const people = Array.from({ length: PEOPLE - 5 }, () => ({ id: randomUUID(), email: uniqueEmail('scale') }))
  await sql`insert into auth.users ${sql(people)}`
  const memberships = people.map((p) => ({ id: randomUUID(), org_id: org, user_id: p.id, role: 'member' }))
  await sql`insert into memberships ${sql(memberships)}`

  for (let i = 0; i < PROJECTS; i++) projects.push(randomUUID())
  await sql`insert into spike_projects ${sql(projects.map((id, i) => ({ id, org_id: org, name: `Project ${i}`, key: `P${i}` })))}`
  const links = projects.flatMap((project_id, i) => [
    // Ten colleagues each, as a company of 300 would have.
    ...Array.from({ length: 10 }, (_, j) => memberships[(i * 7 + j * 29) % memberships.length].id),
    busy.membershipId, ...(i < MINE ? [member.membershipId] : []), ...(i < 2 ? [guest.membershipId] : []),
  ].map((membership_id) => ({ id: randomUUID(), org_id: org, project_id, membership_id })))
  await sql`insert into spike_project_members ${sql(links)}`
  await sql`insert into spike_project_people
    select l.id, l.org_id, l.project_id, m.id, m.user_id, m.role, m.status, m.full_name, m.email
    from spike_project_members l join memberships m on m.id = l.membership_id where l.org_id = ${org}`

  await sql`insert into spike_project_statuses select gen_random_uuid(), p.org_id, p.id, s.name, s.n
    from spike_projects p, unnest(array['To do', 'In progress', 'In review', 'Done']) with ordinality s (name, n) where p.org_id = ${org}`
  await sql`insert into spike_tasks (id, org_id, project_id, number, title, status_id, priority, due_date, assignee_membership_id, position)
    select gen_random_uuid(), p.org_id, p.id, n, 'Task ' || n || ' about something that needs doing soon',
      (select s.id from spike_project_statuses s where s.project_id = p.id and s.position = 1 + n % 4),
      'medium', current_date + n, (select l.membership_id from spike_project_members l where l.project_id = p.id order by l.id limit 1), n
    from spike_projects p, generate_series(1, ${TASKS_EACH}) n where p.org_id = ${org}`
  // Per task: a compacted description of 900 characters, 2 comments, 4 history events of which 1 is
  // older than 90 days.
  await sql`insert into spike_task_updates select gen_random_uuid(), org_id, project_id, id, ${randomBytes(675).toString('base64')}
    from spike_tasks where org_id = ${org}`
  await sql`insert into spike_comments (id, org_id, project_id, task_id, body)
    select gen_random_uuid(), org_id, project_id, id, repeat('A comment of usual length. ', 6) from spike_tasks, generate_series(1, 2) where org_id = ${org}`
  await sql`insert into spike_task_events (id, org_id, project_id, task_id, field, old_value, new_value, synced)
    select gen_random_uuid(), org_id, project_id, id, 'status', 'To do', 'Done', n > 1 from spike_tasks, generate_series(1, 4) n where org_id = ${org}`
}

/** What the service logged as errors or warnings for that user. */
async function serviceErrors(userId, since) {
  const { stdout, stderr } = await promisify(execFile)('docker', ['logs', '--since', since.toISOString(), TEST_POWERSYNC.container], { maxBuffer: 2 ** 26 })
  return `${stdout}\n${stderr}`.split('\n').filter((l) => l.includes(userId) && /"level":"(error|warn)"/.test(l)).map((l) => JSON.parse(l).message)
}

async function measure(user) {
  const start = new Date()
  const device = new Device(user)
  await device.connect()
  await device.sync()
  const firstSyncMs = Date.now() - start.getTime()
  const checkpoints = await checkpointCounts(user.id, start)
  must(checkpoints.length > 0, 'the service logged no checkpoint')
  const { size } = await stat(join(directory, device.file))
  return {
    device,
    numbers: {
      firstSyncMs,
      buckets: Math.max(...checkpoints.map((c) => c.buckets)),
      parameterResults: Math.max(...checkpoints.map((c) => c.parameterResults)),
      rows: (await device.db.get('select count(*) as n from ps_oplog where data is not null')).n,
      fileMB: Math.round(size / 1e5) / 10,
      projects: await device.count('spike_projects'),
      content: await device.content(),
    },
  }
}
function withinLimits(numbers) {
  must(numbers.buckets < LIMIT && numbers.parameterResults < LIMIT, `over the limit: ${JSON.stringify(numbers)}`)
  must(numbers.firstSyncMs < FIRST_SYNC_MS, `first sync took ${numbers.firstSyncMs} ms`)
}

try {
  await seed()
  const seeded = Date.now()
  const watcher = new Device(colleague)
  await watcher.connect()
  await watcher.sync(600_000)
  await watcher.close()
  results.replicationMs = Date.now() - seeded
  console.log('seeded, replicated in', results.replicationMs, 'ms')

  let mine, boss
  // --- size ----------------------------------------------------------------
  await check('a member of 50 projects', async () => {
    const { device, numbers } = await measure(member)
    mine = device
    same(numbers.content, { spike_project_statuses: 4 * MINE, spike_tasks: MINE * TASKS_EACH, spike_task_updates: MINE * TASKS_EACH,
      spike_comments: 2 * MINE * TASKS_EACH, spike_task_events: 3 * MINE * TASKS_EACH }, 'content')
    must(numbers.projects === MINE, `${numbers.projects} projects`)
    withinLimits(numbers)
    return numbers
  })
  await check('the same member, three more first syncs', async () => {
    const times = []
    for (let i = 0; i < 3; i++) { const { device, numbers } = await measure(member); times.push(numbers.firstSyncMs); await device.close() }
    must(Math.max(...times) < FIRST_SYNC_MS, `${times}`)
    return times
  })
  await check('an admin in no project: the whole list, no content', async () => {
    const { device, numbers } = await measure(admin)
    boss = device
    must(numbers.projects === PROJECTS, `${numbers.projects} projects`)
    same(numbers.content, NOTHING, 'content')
    withinLimits(numbers)
    return numbers
  })
  await check('a member of all 200 projects (more than the spec asks)', async () => {
    const { device, numbers } = await measure(busy)
    await device.close()
    must(numbers.content.spike_tasks === PROJECTS * TASKS_EACH, `${numbers.content.spike_tasks} tasks`)
    withinLimits(numbers)
    return numbers
  })

  // --- on demand -------------------------------------------------------------
  const [asked, other] = [projects[100], projects[101]]
  let subscription
  await check('an admin receives the project asked for, and no other', async () => {
    const since = new Date()
    subscription = await boss.subscribe('spike_project_open', { project_id: asked }, { ttl: WEEK })
    await subscription.waitForFirstSync(AbortSignal.timeout(30_000))
    const ms = Date.now() - since.getTime()
    same(await boss.content(asked), await expected(asked), 'the project')
    same(await boss.content(), await expected(asked), 'everything')
    const last = (await checkpointCounts(admin.id, since)).at(-1)
    return { ms, ...last }
  })
  for (const [who, user] of [['a colleague who is not in it', () => colleague], ["another company's admin", () => otherAdmin]])
    await check(`${who} receives nothing for it`, async () => {
      const device = await deviceOf(user())
      const nothing = async (when) => {
        await device.sync()
        same(await device.content(), NOTHING, `content ${when}`)
        must((await device.received(asked)) === 0, `rows of the project in the oplog ${when}`)
      }
      const sub = await device.subscribe('spike_project_open', { project_id: asked }, { ttl: WEEK })
      let told = 'waitForFirstSync resolves'
      await sub.waitForFirstSync(AbortSignal.timeout(10_000)).catch(() => { told = 'waitForFirstSync never resolves' })
      await nothing('after asking')
      const [task] = await sql`select id from spike_tasks where project_id = ${asked} order by id limit 1`
      const history = await device.subscribe('spike_task_history', { task_id: task.id })
      await history.waitForFirstSync(AbortSignal.timeout(10_000)).catch(() => {})
      await nothing('after asking for a history')
      // A change while subscribed.
      await sql`update spike_tasks set title = title || '!' where project_id = ${asked}`
      await nothing('after a change')
      // Values an honest client would not send, one after the other.
      const [start, slow] = [new Date(), []]
      for (const parameters of [null, {}, { project_id: null }, { project_id: '' }, { project_id: '%' }, { project_id: [asked] },
        { project_id: { id: asked } }, { project_id: `${asked}' or '1'='1` }, { project_id: asked.toUpperCase() },
        { project_id: asked, user_id: admin.id }]) {
        await device.subscribe('spike_project_open', parameters)
        const [t, ended] = [Date.now(), device.waitsEnded]
        await nothing(`with ${JSON.stringify(parameters)}`)
        slow.push(`${JSON.stringify(parameters)?.replaceAll(asked, 'ID').replaceAll(admin.id, 'ADMIN')}: ${Date.now() - t} ms, ${device.waitsEnded - ended} retries`)
      }
      const checkpoints = await checkpointCounts(user().id, start)
      must(checkpoints.length > 0, 'the service answered none of the made-up requests')
      await device.close()
      return { told, checkpoints: checkpoints.length, buckets: checkpoints.at(-1).buckets, madeUp: slow, serviceErrors: await serviceErrors(user().id, start) }
    })
  await check('task history: an admin gets all 4 events, the 90-day stream had 3', async () => {
    const [task] = await sql`select id from spike_tasks where project_id = ${other} limit 1`
    const sub = await boss.subscribe('spike_task_history', { task_id: task.id })
    await sub.waitForFirstSync(AbortSignal.timeout(30_000))
    const n = (await boss.db.get('select count(*) as n from spike_task_events where task_id = ?', [task.id])).n
    must(n === 4, `${n} events`)
    must((await boss.count('spike_tasks', other)) === 0, 'and tasks came with it')
    sub.unsubscribe()
  })
  await check('unsubscribed with 7 days to live: stays after a restart, offline and online', async () => {
    subscription.unsubscribe()
    const want = await expected(asked)
    await boss.sync()
    const expiry = async () => (await boss.db.get("select expires_at from ps_stream_subscriptions where stream_name = 'spike_project_open'")).expires_at
    const before = await expiry()
    same(await boss.content(asked), want, 'online, just unsubscribed')
    await boss.close()
    boss.open()
    same(await boss.content(asked), want, 'restarted offline')
    await boss.connect(); await boss.sync()
    same(await boss.content(asked), want, 'reconnected without subscribing')
    await sql`update spike_tasks set title = 'changed' where project_id = ${asked} and number = 1`
    await boss.sync()
    const { title } = await boss.db.get('select title from spike_tasks where project_id = ? and number = 1', [asked])
    must(title === 'changed', 'it no longer receives changes')
    const after = await expiry() // microseconds
    return { daysLeft: Math.round((after / 1000 - Date.now()) / 864e5 * 1000) / 1000, extendedByReconnectingMs: (after - before) / 1000 }
  })
  await check('unsubscribed with 2 seconds to live: goes away', async () => {
    const sub = await boss.subscribe('spike_project_open', { project_id: other }, { ttl: 2 })
    await sub.waitForFirstSync(AbortSignal.timeout(30_000))
    must((await boss.count('spike_tasks', other)) === TASKS_EACH, 'it never came')
    sub.unsubscribe()
    await sleep(4000)
    const online = await boss.count('spike_tasks', other)
    await boss.db.disconnect(); await boss.connect(); await boss.sync()
    must((await boss.count('spike_tasks', other)) === 0, 'still there after reconnecting')
    return { leftWithoutReconnecting: online }
  })

  // --- archiving and losing access -------------------------------------------
  const archive = projects[0]
  await check('archiving removes the content, not the project from the list; restoring brings it back', async () => {
    const want = await expected(archive)
    same(await mine.content(archive), want, 'before')
    await sql`update spike_projects set archived_at = now() where id = ${archive}`
    let t = Date.now(); await mine.sync()
    const archivedMs = Date.now() - t
    same(await mine.content(archive), NOTHING, 'archived')
    must((await mine.count('spike_tasks')) === (MINE - 1) * TASKS_EACH, 'other projects changed')
    must((await mine.db.get('select archived_at from spike_projects where id = ?', [archive])).archived_at, 'not marked in the list')
    await sql`update spike_projects set archived_at = null where id = ${archive}`
    t = Date.now(); await mine.sync()
    same(await mine.content(archive), want, 'restored')
    await sql`update spike_projects set archived_at = now() where id = ${archive}`
    await mine.sync()
    return { archivedMs, restoredMs: Date.now() - t }
  })
  await check('a member opens the archived project on demand, and loses it when removed from it', async () => {
    const sub = await mine.subscribe('spike_project_open', { project_id: archive }, { ttl: WEEK })
    await sub.waitForFirstSync(AbortSignal.timeout(30_000))
    same(await mine.content(archive), await expected(archive), 'opened')
    await sql`delete from spike_project_members where project_id = ${archive} and membership_id = ${member.membershipId}`
    await mine.sync()
    same(await mine.content(archive), NOTHING, 'removed')
    must((await mine.count('spike_projects')) === MINE - 1, 'still in the list')
  })
  await check('a member removed from an unarchived project loses it; added again, gets it back', async () => {
    const id = projects[1]
    await sql`delete from spike_project_members where project_id = ${id} and membership_id = ${member.membershipId}`
    await mine.sync()
    same(await mine.content(id), NOTHING, 'removed')
    await join_(id, member); await mine.sync()
    same(await mine.content(id), await expected(id), 'added')
  })
  await check('a guest receives their two projects and only the people in them', async () => {
    const device = await deviceOf(guest)
    must((await device.count('spike_projects')) === 2, 'projects')
    const want = await sql`select distinct membership_id as id from spike_project_people where project_id in ${sql(projects.slice(0, 2))}`
    const got = await device.db.getAll('select id from memberships')
    same(got.map((r) => r.id).sort(), [...new Set([...want.map((r) => r.id), guest.membershipId])].sort(), 'people')
    await device.close()
    return { people: got.length }
  })
  await check('an admin who becomes a member loses the opened project and the list', async () => {
    same(await boss.content(asked), await expected(asked), 'before')
    await sql`insert into memberships (id, org_id, user_id, role) values (${randomUUID()}, ${org}, ${otherAdmin.id}, 'admin')` // a company needs one
    await sql`update memberships set role = 'member' where id = ${admin.membershipId}`
    await boss.sync()
    same(await boss.content(), NOTHING, 'content')
    must((await boss.count('spike_projects')) === 0, 'list')
  })
  await check('a deactivated member loses everything', async () => {
    await sql`update memberships set status = 'deactivated' where id = ${member.membershipId}`
    await mine.sync()
    same(await mine.content(), NOTHING, 'content')
    must((await mine.count('spike_projects')) === 0, 'list')
  })
} catch (e) {
  results.cases.push({ name: 'harness', pass: false, error: e.stack })
  console.log(e)
} finally {
  await Promise.all(devices.map((d) => d.close().catch(() => {})))
  await rm(directory, { recursive: true, force: true })
  // The company and its people stay in the test database, as those of the server tests do.
  await sql.end()
}
mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
writeFileSync(new URL('../results/scale.json', import.meta.url), JSON.stringify(results, null, 1) + '\n')
process.exit(results.cases.every((c) => c.pass) ? 0 : 1)
