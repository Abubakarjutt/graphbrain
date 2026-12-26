// Two accounts, each with a PowerSync client of its own, co-editing on the test stack.
// Run it with ./stack.sh, which adds the table and stream it needs and removes them again.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { column, PowerSyncDatabase, Schema, Table } from '@powersync/node'
import { asOwnerFor, asUser } from '../../../apps/server/src/db.ts'
import { addMember } from '../../../apps/server/test/helpers/app.ts'
import { createOrg, createUser, sql, uniqueEmail } from '../../../apps/server/test/helpers/db.ts'
import { TEST_POWERSYNC } from '../../../apps/server/test/helpers/target.ts'
import { BATCH_MS, Client, FlatClient, TextClient, Y, decode, encode, sleep } from './client.mjs'
import { compact, everTyped, lost } from './find.mjs'
import { mentionsIn } from './objects.mjs'
import { LIST, PLAIN, TASKS } from './scenarios.mjs'

const { text } = column
const schema = new Schema({
  spike_updates: new Table({ org_id: text, task_id: text, author: text, data: text }, { indexes: { task: ['task_id'] } }),
})
const results = { cases: [], sizes: {} }
const count = (all, word) => all.split(word).length - 1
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
async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return; await sleep(50) }
  throw new Error(`timed out: ${what}`)
}

const directory = await mkdtemp(join(tmpdir(), 'coedit-'))

/** One person's device: a PowerSync database file, and open descriptions over it. */
class Device {
  refuse = false // the server says no, as when the task was reassigned meanwhile
  refused = []
  open = new Map()
  constructor(name, user, orgId) {
    Object.assign(this, { name, user, orgId, file: `${randomUUID()}.db` })
    this.start()
  }
  start() {
    this.db = new PowerSyncDatabase({ schema, database: { dbFilename: this.file, dbLocation: directory, readWorkerCount: 1 } })
    this.stop = this.db.onChange({ onChange: () => this.pull() }, { tables: ['spike_updates'] })
  }
  connect() {
    return this.db.connect({
      powerSyncEndpoint: TEST_POWERSYNC.url,
      authenticator: { resolveCredentials: async () => this.user.token },
      upload: ({ database }) => this.upload(database),
      checkpointMode: 'requests',
      retryDelayMs: 500,
    })
  }
  // The test stack has no REST service, so this stands in for the write API: it inserts as the
  // signed-in user, with row-level security.
  async upload(database) {
    const tx = await database.getNextCrudTransaction()
    if (!tx) return
    for (const op of tx.crud) {
      must(op.op === 'PUT', `unexpected ${op.op}`)
      const { org_id, task_id, author, data } = op.opData
      if (this.refuse) { this.refused.push(data); continue }
      await asUser(sql, this.user.id, (t) => t`insert into spike_updates (id, org_id, task_id, author, data)
        values (${op.id}, ${org_id}, ${task_id}, ${author}, ${data}) on conflict (id) do nothing`)
      // As the server would: adds whom the row mentions, never takes anybody away. Two at once wait for each other.
      const mentioned = mentionsIn(decode(data))
      if (mentioned.length) await asOwnerFor(sql, this.user.id, (t) => t`update tasks set description_mentions =
        (select jsonb_agg(distinct x) from jsonb_array_elements(description_mentions || ${t.json(mentioned)}) x) where id = ${task_id}`)
    }
    await tx.complete()
  }
  rows(taskId) { return this.db.getAll('select id, data from spike_updates where task_id = ?', [taskId]) }
  async edit(taskId, Layout = Client) {
    const rows = await this.rows(taskId)
    const client = new Layout(this.name, {
      rows: rows.map((r) => r.data),
      onRow: (data) => {
        const id = randomUUID()
        seen.add(id)
        const write = this.db.execute('insert into spike_updates (id, org_id, task_id, author, data) values (?, ?, ?, ?, ?)',
          [id, this.orgId, taskId, this.user.id, data])
        this.writes = Promise.all([this.writes, write])
      },
    })
    const seen = new Set(rows.map((r) => r.id))
    this.open.set(taskId, { client, seen })
    await sleep(20)
    return client
  }
  async pull() {
    for (const [taskId, { client, seen }] of this.open)
      for (const { id, data } of await this.rows(taskId))
        if (!seen.has(id)) { seen.add(id); client.receive(data) }
  }
  async pending() { return (await this.db.get('select count(*) as n from ps_crud')).n }
  /** Own edits written and uploaded, and everything on the server received. */
  async settle() {
    await sleep(BATCH_MS + 100)
    await this.writes
    await until(`${this.name} uploads`, async () => (await this.pending()) === 0)
    await (await this.db.requestCheckpoint()).waitForSync({ signal: AbortSignal.timeout(30_000) })
    await this.pull()
  }
  async closeDocs() { for (const { client } of this.open.values()) client.close(); this.open.clear() }
  async restart() {
    await sleep(BATCH_MS + 100)
    await this.writes
    await this.shut()
    this.start()
  }
  async shut() { await this.closeDocs(); this.stop(); await this.db.close() }
}

const inPostgres = (taskId) => sql`select id, data from spike_updates where task_id = ${taskId} order by created_at, id`
async function rebuilt(taskId, Layout) {
  const c = new Layout('postgres', { rows: (await inPostgres(taskId)).map((r) => r.data) })
  await sleep(5)
  const json = c.json()
  c.close()
  return json
}
/** Both editors, and a document rebuilt from the rows in Postgres, are the same. */
async function same(taskId, a, b, Layout = a.constructor) {
  must(a.json() === b.json(), `A and B differ: ${a.shape()} | ${b.shape()}`)
  must((await rebuilt(taskId, Layout)) === a.json(), 'the rows in Postgres give another document')
}
function words(all, once, never = []) {
  const wrong = [...once.filter((w) => count(all, w) !== 1).map((w) => `${w}: ${count(all, w)} times`),
    ...never.filter((w) => count(all, w)).map((w) => `${w} not deleted`)]
  must(!wrong.length, `${wrong.join(', ')} in ${JSON.stringify(all)}`)
}

/**
 * The server job: devices get one small row without deleted text, the server keeps one with it. Lost
 * text is looked for first. The row made for devices never goes back into history: it could replace
 * text there by its own gaps.
 */
async function compactTask(taskId, authorId) {
  return sql.begin(async (t) => {
    const rows = await t`select id, data from spike_updates where task_id = ${taskId} order by created_at, id`
    const [old] = await t`select data, device_row from spike_history where task_id = ${taskId}`
    const history = [...(old ? [old.data] : []), ...rows.filter((r) => r.id !== old?.device_row).map((r) => r.data)]
    const found = lost(history).map(({ text, line }) => ({ text, line }))
    const [kept, id] = [compact.keep(history), randomUUID()]
    await t`insert into spike_updates (id, org_id, task_id, author, data) values (${id}, ${orgId}, ${taskId}, ${authorId}, ${compact.drop(rows.map((r) => r.data))})`
    await t`delete from spike_updates where id in ${t(rows.map((r) => r.id))}`
    await t`insert into spike_history values (${taskId}, ${kept}, ${id}) on conflict (task_id) do update set data = excluded.data, device_row = excluded.device_row`
    return { found, typed: everTyped([kept]).join('\n') }
  })
}

const onlyHistory = process.argv[2] === 'history'
let A, B, orgId
try {
  const admin = await createUser(uniqueEmail('coedit'))
  ;({ orgId } = await createOrg(admin.id))
  const member = await addMember(orgId, 'member')
  A = new Device('A', admin, orgId)
  B = new Device('B', member, orgId)
  await A.connect(); await B.connect()

  if (onlyHistory) {
  // Task 1b: B works offline while A changes the structure and the server compacts, twice.
  for (const Layout of [FlatClient, TextClient])
    for (const [name, editA, editB, typed] of [
      ['B types in a line that A joins to the one before', (c) => c.join('golf'), (c) => { c.typeAfter('hotel', ' zulu'); c.remove('india') }, ['zulu']],
      ['A indents and makes a list, B types in the same line', (c) => { c.toList('hotel'); c.indent('hotel') }, (c) => c.typeAfter('hotel', ' zulu'), ['zulu']],
      ['both split the same paragraph', (c) => c.enter('bravo'), (c) => c.enter('delta'), []],
      ...(Layout === TextClient ? [['B mentions somebody in a line that A joins to the one before', (c) => c.join('golf'), (c) => { c.mention('hotel', 'Zoe'); c.remove('india') }, ['@Zoe']]] : []),
    ])
      await check(`${Layout.layout}: ${name}, compacted meanwhile`, async () => {
        const id = randomUUID()
        const [x, y] = [await A.edit(id, Layout), await B.edit(id, Layout)]
        x.seed(PLAIN); await A.settle(); await B.settle()
        must(y.json() === x.json(), 'B did not get the text')
        await compactTask(id, A.user.id); await B.settle()
        await B.db.disconnect()
        editA(x); editB(y)
        await sleep(BATCH_MS + 100); await B.writes
        await A.settle()
        await compactTask(id, A.user.id); await A.settle()
        must((await B.pending()) > 0, 'B has nothing unsent')
        await B.connect(); await B.settle(); await A.settle()
        const { found, typed: history } = await compactTask(id, A.user.id)
        await A.settle(); await B.settle()
        await same(id, x, y)
        const all = 'alpha bravo charlie delta echo foxtrot golf hotel india'.split(' ').concat(typed)
        const missing = all.filter((w) => !history.includes(w))
        must(!missing.length, `not in history: ${missing}`)
        const gone = typed.filter((w) => !x.text().includes(w))
        must(gone.every((w) => found.some((f) => f.text.includes(w))), `lost and not noticed: ${gone}`)
        return { document: x.shape(), found, doubled: all.filter((w) => count(x.text(), w) > 1) }
      })
  // Task 1e, with the real tasks table and its trigger: who is told of a mention.
  await check('text: a mention that both delete and both bring back, offline, is there once and told once', async () => {
    const zoe = await addMember(orgId, 'member')
    const [project, status, task] = [randomUUID(), randomUUID(), randomUUID()]
    const me = (await sql`select id from memberships where org_id = ${orgId} and user_id = ${admin.id}`)[0].id
    await sql`insert into projects (id, org_id, name, key, colour, created_by_membership_id) values (${project}, ${orgId}, 'Website', 'WEB', 'blue', ${me})`
    for (const p of [me, member.membershipId, zoe.membershipId]) await sql`insert into project_members (id, org_id, project_id, membership_id, role) values (${randomUUID()}, ${orgId}, ${project}, ${p}, 'member')`
    await sql`insert into project_statuses (id, org_id, project_id, name, category, colour, position) values (${status}, ${orgId}, ${project}, 'To do', 'not_started', 'grey', 'V')`
    await sql`insert into tasks (id, org_id, project_id, title, status_id, position, created_by_membership_id) values (${task}, ${orgId}, ${project}, 'Mentions', ${status}, 'V', ${me})`
    const told = async () => (await sql`select user_id from notifications where task_id = ${task} and type = 'mention'`).map((n) => n.user_id)
    const [x, y] = [await A.edit(task, TextClient), await B.edit(task, TextClient)]
    x.seed(PLAIN); await A.settle(); await B.settle()
    x.mention('hotel', 'Zoe', zoe.membershipId); await A.settle(); await B.settle()
    must(JSON.stringify(await told()) === JSON.stringify([zoe.id]), `told after the mention: ${await told()}`)
    await A.db.disconnect(); await B.db.disconnect()
    for (const c of [x, y]) { c.binding.undo.stopCapturing(); c.remove('@Zoe') }
    await sleep(BATCH_MS + 100) // the deletion is a row of its own
    for (const c of [x, y]) { c.editor.commands.undo(); await sleep(20) }
    await sleep(BATCH_MS + 100); await A.writes; await B.writes
    await A.connect(); await B.connect(); await A.settle(); await B.settle(); await A.settle()
    await same(task, x, y)
    must(count(x.text(), '@Zoe') === 1, x.text())
    must((await told()).length === 1, `told ${(await told()).length} times`)
    y.mention('alpha', 'Zoe', zoe.membershipId); await B.settle(); await A.settle()
    return { document: x.shape(), told: (await told()).length, afterASecondMention: 'not told again' }
  })
  } else {
  const task = randomUUID()
  let a = await A.edit(task)
  let b = await B.edit(task)

  await check('online: both type and format at the same time', async () => {
    a.seed([...PLAIN, ...TASKS])
    await A.settle(); await B.settle()
    must(b.json() === a.json(), 'B did not get the text')
    for (let i = 0; i < 20; i++) {
      a.type(a.at('foxtrot'), String.fromCharCode(65 + i)); b.typeAfter('india', String.fromCharCode(97 + i))
      if (i === 10) { a.select('golf').toggleBold(); b.select('alpha').toggleItalic() }
      await sleep(100)
    }
    await A.settle(); await B.settle(); await A.settle()
    await same(task, a, b)
    must(a.text().includes('ABCDEFGHIJKLMNOPQRSTfoxtrot'), 'letters of A are out of order')
    must(count(a.text(), 'indiatsrqponmlkjihgfedcba') === 1, 'letters of B are out of order')
    return a.shape()
  })

  await check('offline: both edit, B restarts, then reconnect', async () => {
    await A.db.disconnect(); await B.db.disconnect()
    const before = (await inPostgres(task)).length
    a.remove('bravo', 'delta'); a.typeAfter('hotel', ' yankee')
    b.remove('charlie', 'echo'); b.select('alpha', 'bravo').toggleBold(); b.typeAfter('milk', ' zulu')
    b.typeAfter('alpha', ' xray')
    await sleep(BATCH_MS + 100); await A.writes
    await B.restart()
    b = await B.edit(task)
    must(count(b.text(), 'zulu') === 1, 'B lost its edits in the restart')
    must((await inPostgres(task)).length === before, 'offline edits reached Postgres')
    must((await A.pending()) > 0 && (await B.pending()) > 0, 'nothing waits to be uploaded')
    await A.connect(); await B.connect()
    await A.settle(); await B.settle(); await A.settle()
    await same(task, a, b)
    words(a.text(), ['alpha', 'yankee', 'zulu', 'xray', 'milk', 'eggs', 'bread'], ['bravo', 'charlie', 'delta', 'echo'])
    return a.shape()
  })

  await check('compaction while B is offline with unsent edits', async () => {
    await B.db.disconnect()
    b.typeAfter('eggs', ' whiskey'); b.remove('hotel'); await sleep(BATCH_MS + 100)
    b.typeAfter('whiskey', ' victor')
    a.typeAfter('bread', ' uniform'); await A.settle()
    const old = await inPostgres(task)
    const merged = encode(Y.mergeUpdates(old.map((r) => decode(r.data))))
    await sql.begin(async (t) => {
      await t`insert into spike_updates (id, org_id, task_id, author, data) values (${randomUUID()}, ${orgId}, ${task}, ${admin.id}, ${merged})`
      await t`delete from spike_updates where id in ${t(old.map((r) => r.id))}`
    })
    await A.settle()
    must((await A.rows(task)).length === 1, 'A still has the old rows')
    await sleep(BATCH_MS + 100); await B.writes
    must((await B.pending()) > 0, 'B has nothing unsent')
    await B.connect(); await B.settle(); await A.settle()
    await same(task, a, b)
    words(a.text(), ['whiskey', 'victor', 'uniform', 'yankee', 'zulu', 'xray'], ['hotel'])
    // And opened afresh from what each device has now.
    for (const d of [A, B]) {
      const rows = await d.rows(task)
      const fresh = new Client('fresh', { rows: rows.map((r) => r.data) }); await sleep(5)
      must(fresh.json() === a.json(), `${d.name}'s rows give another document`)
      fresh.close()
    }
    return { rowsMerged: old.length, charsBefore: old.reduce((n, r) => n + r.data.length, 0), charsAfter: merged.length, shape: a.shape() }
  })

  await check('refusal: B\'s rows go, its text can be recovered', async () => {
    await B.db.disconnect()
    b.typeAfter('milk', ' tango'); await sleep(BATCH_MS + 100)
    b.typeAfter('tango', ' sierra'); await sleep(BATCH_MS + 100); await B.writes
    const rowsBefore = (await B.rows(task)).length
    B.refuse = true
    await B.connect(); await B.settle()
    B.refuse = false
    const rows = (await B.rows(task)).map((r) => r.data)
    must(rows.length === rowsBefore - 2 && B.refused.length === 2, `B has ${rows.length} of ${rowsBefore} rows, ${B.refused.length} refused`)
    must(b.text().includes('tango'), 'the open document should still show it: nothing was rebuilt yet')
    await B.closeDocs()
    b = await B.edit(task)
    words(b.text(), ['milk'], ['tango', 'sierra'])
    await same(task, a, b)
    const copy = new Client('copy', { rows: [...rows, ...B.refused] }); await sleep(5)
    const recovered = copy.text()
    copy.close()
    words(recovered, ['tango', 'sierra'])
    b.typeAfter('milk', ' romeo'); await B.settle(); await A.settle()
    await same(task, a, b)
    words(a.text(), ['romeo'], ['tango', 'sierra'])
    return { recovered }
  })

  // The two worst cases of memory.mjs, to see that they are the same end to end.
  for (const [name, html, editA, editB, once] of [
    ['both make the same paragraph a list, offline', PLAIN,
      (c) => c.toList('hotel'), (c) => c.toList('hotel'), ['golf', 'hotel', 'india']],
    ['B types in a list item that A indents, offline', LIST,
      (c) => c.indent('two'), (c) => c.typeAfter('two', ' zulu'), ['one', 'two', 'three', 'zulu']],
  ])
    await check(name, async () => {
      const id = randomUUID()
      const [x, y] = [await A.edit(id), await B.edit(id)]
      x.seed(html); await A.settle(); await B.settle()
      await A.db.disconnect(); await B.db.disconnect()
      editA(x); editB(y)
      await sleep(BATCH_MS + 100); await A.writes; await B.writes
      await A.connect(); await B.connect()
      await A.settle(); await B.settle(); await A.settle()
      await same(id, x, y)
      words(x.text(), once)
    })

  // 1,000 keys of prose typed in real time at the end: every 20th a backspace, every 100th Enter.
  await check('size of the rows after 1,000 keys', async () => {
    const prose = 'Offline editing has to survive a train tunnel and still merge cleanly afterwards. '
    await Promise.all([5, 10].map(async (rate) => {
      const id = randomUUID()
      const x = await A.edit(id)
      const y = await B.edit(id)
      const start = performance.now()
      for (let i = 0, at = 0; i < 1000; i++) {
        const { state, view } = x.editor
        const end = state.doc.content.size - 1
        if (i % 100 === 99) { x.editor.commands.setTextSelection(end); x.press('Enter') }
        else if (i % 20 === 19) view.dispatch(state.tr.delete(end - 1, end))
        else x.type(end, prose[at++ % prose.length])
        await sleep(Math.max(0, start + ((i + 1) * 1000) / rate - performance.now()))
      }
      await A.settle(); await B.settle()
      await same(id, x, y)
      const [size] = await sql`select count(*)::int as rows, sum(length(data))::int as base64,
        sum(pg_column_size(u.*))::int as row_bytes, max(length(data))::int as longest from spike_updates u where task_id = ${id}`
      const updates = (await inPostgres(id)).map((r) => decode(r.data))
      results.sizes[`${rate} keys a second`] = {
        ...size, textChars: x.text().length,
        yjsBytes: updates.reduce((n, u) => n + u.length, 0),
        mergedBytes: Y.mergeUpdates(updates).length,
        snapshotBytes: Y.encodeStateAsUpdate(x.doc).length,
      }
    }))
    return results.sizes
  })
  }
} catch (e) {
  results.cases.push({ name: 'harness', pass: false, error: e.stack })
  console.log(e)
} finally {
  await A?.shut(); await B?.shut()
  await rm(directory, { recursive: true, force: true })
  // The company and its two accounts stay in the test database, as those of the server tests do.
  await sql.end()
}
mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
writeFileSync(new URL(onlyHistory ? '../results/stack-history.json' : '../results/stack.json', import.meta.url), JSON.stringify(results, null, 1) + '\n')
process.exit(results.cases.every((c) => c.pass) ? 0 : 1)
