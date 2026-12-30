import { randomInt } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emailUnread, startEmailUnread, type Backoff } from '../src/jobs/emailUnread'
import type { Mail } from '../src/mail'
import { addMember, APP_URL, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject, addProjectMember, insertRow, type TestProject } from './helpers/projects'

afterAll(() => sql.end())

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

type Company = { orgId: string; slug: string; admin: Person }

async function company(name = 'Acme'): Promise<Company> {
  const user = await createUser(uniqueEmail('admin'))
  const { orgId, membershipId } = await createOrg(user.id)
  await sql`update orgs set name = ${name} where id = ${orgId}`
  const [org] = await sql`select slug from orgs where id = ${orgId}`
  return { orgId, slug: org!.slug as string, admin: { ...user, membershipId } }
}

let acme: Company
let project: TestProject
let ana: Person
let now: Date

beforeAll(async () => {
  acme = await company()
  ana = await addMember(acme.orgId, 'member')
  project = await addProject(acme.orgId, acme.admin, [[ana]])
})

beforeEach(() => {
  // The job reads every notification there is, and the other test files make their own
  // ones today. A time long ago keeps each test to the rows it makes itself.
  now = new Date(Date.UTC(1980, 0, 1) + randomInt(7000) * DAY + randomInt(DAY))
})

const ago = (ms: number) => new Date(now.getTime() - ms)

/** An unread notification of `person`, 31 minutes old unless said otherwise. */
const note = (person: Person, values: Record<string, unknown> = {}, orgId = acme.orgId) =>
  insertRow('notifications', {
    org_id: orgId,
    user_id: person.id,
    type: 'assigned',
    project_id: project.id,
    task_id: project.task,
    created_at: ago(31 * MINUTE),
    ...values,
  })

const emailedAt = async (id: string) => {
  const [row] = await sql`select emailed_at from notifications where id = ${id}`
  return row!.emailed_at as Date | null
}

/** Runs the job and returns the mails to these people. Others fail nothing. */
async function run(
  people: Person[],
  onSend: (mail: Mail) => Promise<void> | void = () => {},
  query: typeof sql = sql,
) {
  const addresses = new Set(people.map((p) => p.email))
  const mails: Mail[] = []
  await emailUnread(
    query,
    async (mail) => {
      if (!addresses.has(mail.to)) return
      await onSend(mail)
      mails.push(mail)
    },
    APP_URL,
    now,
  )
  return mails
}

/**
 * A sql whose query naming `person` fails once, to show that one person's database
 * trouble ends neither the run nor anyone else's mail.
 */
function sqlFailingFor(person: Person) {
  let failed = false
  const wrapper = (...args: unknown[]) => {
    if (!failed && args.some((arg) => arg === person.id)) {
      failed = true
      throw new Error('the database is down')
    }
    return (sql as (...a: unknown[]) => unknown)(...args)
  }
  return wrapper as unknown as typeof sql
}

/** A new member of the project, who has no notifications from long ago. */
async function newMember(role: 'member' | 'guest' = 'member') {
  const person = await addMember(acme.orgId, role)
  await addProjectMember(acme.orgId, project.id, person)
  return person
}

const newTask = (title: string) =>
  insertRow('tasks', {
    ...{ org_id: acme.orgId, project_id: project.id, title, number: 0, position: 'V' },
    ...{ status_id: project.todo, created_by_membership_id: acme.admin.membershipId },
  })

const link = (task = project.task, slug = acme.slug) =>
  `${APP_URL}/c/${slug}/p/WEB/${task}`

describe('timing', () => {
  it('waits until an item has been unread for 30 minutes, and mails it once', async () => {
    const person = await newMember()
    const id = await note(person, { created_at: ago(29 * MINUTE) })
    expect(await run([person])).toEqual([])
    expect(await emailedAt(id)).toBeNull()

    now = new Date(now.getTime() + 2 * MINUTE)
    expect(await run([person])).toHaveLength(1)
    expect(await emailedAt(id)).toEqual(now)

    now = new Date(now.getTime() + 5 * MINUTE)
    expect(await run([person])).toEqual([])
  })

  it('leaves out what is read, already mailed or older than the inbox shows', async () => {
    const person = await newMember()
    await note(person, { read_at: ago(MINUTE) })
    await note(person, { emailed_at: ago(MINUTE) })
    await note(person, { created_at: ago(91 * DAY) })
    expect(await run([person])).toEqual([])
  })

  it('does not mail what is read while the job is sending to others', async () => {
    const people = [await newMember(), await newMember()]
    const ids = [await note(people[0]!), await note(people[1]!)]
    const mails = await run(people, async (mail) => {
      const other = mail.to === people[0]!.email ? ids[1]! : ids[0]!
      await sql`update notifications set read_at = now() where id = ${other}`
    })
    expect(mails).toHaveLength(1)
  })
})

describe('the mail', () => {
  it('goes once to each person, with a line and a link for each task', async () => {
    const [bo, cy] = [await newMember(), await newMember()]
    const other = await newTask('Write docs')
    const [row] = await sql`select number from tasks where id = ${other}`
    await note(bo)
    await note(bo, { type: 'comment', comment_id: project.comment })
    await note(bo, { type: 'mention', task_id: other })
    await note(bo, { type: 'added', task_id: null })
    await note(cy, { type: 'status' })

    const mails = await run([bo, cy])
    expect(mails.map((m) => m.to).sort()).toEqual([bo.email, cy.email].sort())
    const toBo = mails.find((m) => m.to === bo.email)!
    expect(toBo.subject).toBe('3 unread items on Graphbrain')
    expect(toBo.text).toContain(`WEB-1 Fix login\n  Assigned to you, New comment\n  ${link()}\n`)
    expect(toBo.text).toContain(
      `WEB-${row!.number} Write docs\n  You were mentioned\n  ${link(other)}\n`,
    )
    expect(toBo.text).toContain(`You were added to this project\n  ${APP_URL}/c/${acme.slug}/p/WEB\n`)
    const toCy = mails.find((m) => m.to === cy.email)!
    expect(toCy.subject).toBe('1 unread item on Graphbrain')
    expect(toCy.text).not.toContain('Write docs')
  })

  it('holds no comment text and nothing of a task history, also for a guest', async () => {
    const guest = await newMember('guest')
    await sql`update comments set body = 'the secret plan' where id = ${project.comment}`
    await note(guest, { type: 'comment', comment_id: project.comment })
    await note(guest, { type: 'status', actor_membership_id: ana.membershipId })
    const [mail] = await run([guest])
    const all = `${mail!.subject}\n${mail!.text}`
    expect(all).toContain('Fix login')
    for (const hidden of ['secret', 'To do', 'Done', ana.email]) expect(all).not.toContain(hidden)
  })

  it('keeps two companies apart', async () => {
    // The same name, so only the grouping by company can tell them apart.
    const other = await company()
    const person = await newMember()
    const [user] = await sql`select id from profiles where id = ${person.id}`
    const membershipId = await insertRow('memberships', {
      org_id: other.orgId,
      user_id: user!.id,
      role: 'member',
    })
    const theirs = await addProject(other.orgId, other.admin, [[{ ...person, membershipId }]])
    await note(person)
    await note(person, { project_id: theirs.id, task_id: theirs.task }, other.orgId)

    const mails = await run([person])
    expect(mails).toHaveLength(1)
    const sections = mails[0]!.text.split('== Acme ==').slice(1)
    expect(sections).toHaveLength(2)
    const mine = sections.find((s) => s.includes(link()))!
    const elsewhere = sections.find((s) => s.includes(link(theirs.task, other.slug)))!
    expect(mine).not.toBe(elsewhere)
    expect(mine).not.toContain(other.slug)
    expect(elsewhere).not.toContain(acme.slug)
  })

  it('takes control and direction characters out of names and titles', async () => {
    const evil = await company('Ev\u202eil\u0007\r\nBcc: x@example.com')
    const person = evil.admin
    const theirs = await addProject(evil.orgId, evil.admin, [])
    await sql`update projects set name = ${'We\u2066b\nsite'} where id = ${theirs.id}`
    await sql`update tasks set title = ${'Fix\r\n\u001b[2Jlog\u202ein'} where id = ${theirs.task}`
    await sql`update tasks set title = ${'\u202e\u200f'} where id = ${theirs.subtask}`
    await note(person, { project_id: theirs.id, task_id: theirs.task }, evil.orgId)
    await note(person, { project_id: theirs.id, task_id: theirs.subtask }, evil.orgId)

    const [mail] = await run([person])
    expect(mail!.text).toContain('== Evil Bcc: x@example.com ==\n')
    expect(mail!.text).toContain('Project: Web site\n')
    expect(mail!.text).toContain('WEB-1 Fix [2Jlogin\n')
    expect(mail!.text).toContain('WEB-2 Untitled task\n')
    expect(mail!.text.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u)
  })
})

describe('who gets no mail', () => {
  it('somebody who switched it off', async () => {
    const person = await newMember()
    await sql`update profiles set email_notifications = false where id = ${person.id}`
    const id = await note(person)
    expect(await run([person])).toEqual([])
    expect(await emailedAt(id)).toBeNull()
  })

  it('somebody who can no longer see the project', async () => {
    const [removed, deactivated, demoted] = [
      await newMember(),
      await newMember('guest'),
      await addMember(acme.orgId, 'admin'),
    ]
    const ids = [
      await note(removed),
      await note(deactivated),
      await note(demoted, { type: 'no_manager', task_id: null }),
    ]
    await sql`delete from project_members where membership_id = ${removed.membershipId}`
    await sql`update memberships set status = 'deactivated' where id = ${deactivated.membershipId}`
    await sql`update memberships set role = 'member' where id = ${demoted.membershipId}`
    expect(await run([removed, deactivated, demoted])).toEqual([])
    for (const id of ids) expect(await emailedAt(id)).toBeNull()
  })

  it('an admin who sees the project without being on it does get it', async () => {
    const admin = await addMember(acme.orgId, 'admin')
    await note(admin, { type: 'no_manager', task_id: null })
    const [mail] = await run([admin])
    expect(mail!.text).toContain('This project has no manager')
  })

  it('nobody about a task in the bin, until it is restored', async () => {
    const person = await newMember()
    const task = await newTask('Old idea')
    const id = await note(person, { task_id: task })
    await sql`update tasks set deleted_at = now() where id = ${task}`
    expect(await run([person])).toEqual([])
    expect(await emailedAt(id)).toBeNull()
    await sql`update tasks set deleted_at = null where id = ${task}`
    expect(await run([person])).toHaveLength(1)
  })

  it('nobody about a deleted comment', async () => {
    const person = await newMember()
    const comment = await insertRow('comments', {
      ...{ org_id: acme.orgId, project_id: project.id, task_id: project.task },
      ...{ author_membership_id: ana.membershipId, body: 'Oops' },
    })
    await note(person, { type: 'comment', comment_id: comment })
    await sql`update comments set deleted_at = now(), body = '' where id = ${comment}`
    expect(await run([person])).toEqual([])
  })
})

describe('caps', () => {
  it('mails at most 25 items, says how many more are coming, and mails the rest next run', async () => {
    const person = await newMember()
    for (let i = 0; i < 30; i++) await note(person, { task_id: await newTask(`Task ${i}`) })

    const [mail] = await run([person])
    expect(mail!.subject).toBe('25 unread items on Graphbrain')
    expect(mail!.text).toContain('... and 5 more items')
    const [{ mailed }] = await sql`select count(*)::int as mailed from notifications where emailed_at = ${now}`
    expect(mailed).toBe(25)

    now = new Date(now.getTime() + 5 * MINUTE)
    const [rest] = await run([person])
    expect(rest!.subject).toBe('5 unread items on Graphbrain')
    expect(rest!.text).not.toContain('... and')
  })

  it('mails at most 500 rows of one person in a run, and the rest in later runs', async () => {
    const person = await newMember()
    await sql`
      insert into notifications (org_id, user_id, type, project_id, task_id, created_at)
      select ${acme.orgId}, ${person.id}, 'assigned', ${project.id}, ${project.task}, ${ago(31 * MINUTE)}
      from generate_series(1, 501)`

    const [mail] = await run([person])
    expect(mail!.subject).toBe('1 unread item on Graphbrain')
    const [{ mailed }] = await sql`select count(*)::int as mailed from notifications where emailed_at = ${now}`
    expect(mailed).toBe(500)

    now = new Date(now.getTime() + 5 * MINUTE)
    const [rest] = await run([person])
    expect(rest!.subject).toBe('1 unread item on Graphbrain')
  })
})

describe('a send that fails', () => {
  it('is tried again, and stops nobody else getting theirs', async () => {
    const [down, up] = [await newMember(), await newMember()]
    const [failed, sent] = [await note(down), await note(up)]
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const first = await run([down, up], (mail) => {
        if (mail.to === down.email) throw new Error('smtp down')
      })
      expect(first.map((m) => m.to)).toEqual([up.email])
      expect(await emailedAt(failed)).toBeNull()
      expect(await emailedAt(sent)).toEqual(now)
      expect(log).toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }

    now = new Date(now.getTime() + 5 * MINUTE)
    expect((await run([down, up])).map((m) => m.to)).toEqual([down.email])
    expect(await emailedAt(failed)).toEqual(now)
  })

  it('waits longer after each failure, up to six hours, and forgets the wait on success', async () => {
    const person = await newMember()
    const id = await note(person)
    const backoff: Backoff = new Map()
    let attempts = 0
    const failing = async () => {
      attempts++
      throw new Error('smtp down')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // The first failure is tried again on the next run, five minutes later.
      await emailUnread(sql, failing, APP_URL, now, backoff)
      expect(backoff.get(person.id)).toEqual({
        failures: 1,
        next: new Date(now.getTime() + 5 * MINUTE),
      })

      // Within the wait, the person is not even asked for their rows.
      await emailUnread(sql, failing, APP_URL, now, backoff)
      expect(attempts).toBe(1)

      // After the wait, the attempt fails again and the wait doubles.
      now = new Date(now.getTime() + 5 * MINUTE)
      await emailUnread(sql, failing, APP_URL, now, backoff)
      expect(attempts).toBe(2)
      expect(backoff.get(person.id)!.next.getTime() - now.getTime()).toBe(10 * MINUTE)

      // Each failure in a row doubles the wait, up to six hours at most.
      for (let failures = 3; failures <= 8; failures++) {
        now = new Date(backoff.get(person.id)!.next.getTime())
        await emailUnread(sql, failing, APP_URL, now, backoff)
        expect(backoff.get(person.id)!.failures).toBe(failures)
        expect(backoff.get(person.id)!.next.getTime() - now.getTime()).toBeLessThanOrEqual(
          6 * 60 * MINUTE,
        )
      }
      expect(backoff.get(person.id)!.next.getTime() - now.getTime()).toBe(6 * 60 * MINUTE)

      // A send that succeeds forgets the wait and mails the item.
      now = new Date(backoff.get(person.id)!.next.getTime())
      await emailUnread(sql, async () => {}, APP_URL, now, backoff)
      expect(backoff.has(person.id)).toBe(false)
      expect(await emailedAt(id)).toEqual(now)
    } finally {
      log.mockRestore()
    }
  })
})

describe('the claim before sending', () => {
  it('claims the rows before the mail goes, so a run stopped mid-send mails nothing twice', async () => {
    const person = await newMember()
    const id = await note(person)
    let claimedAtSend: Date | null = null
    const [mail] = await run([person], async () => {
      claimedAtSend = await emailedAt(id)
    })
    expect(claimedAtSend).toEqual(now)
    expect(await emailedAt(id)).toEqual(now)
    expect(mail!.subject).toBe('1 unread item on Graphbrain')
  })
})

describe('a database trouble', () => {
  it('stops nobody else, and the person is tried again next run', async () => {
    const [trouble, fine] = [await newMember(), await newMember()]
    const [theirs, ok] = [await note(trouble), await note(fine)]
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const mails = await run([trouble, fine], () => {}, sqlFailingFor(trouble))
      expect(mails.map((m) => m.to)).toEqual([fine.email])
      expect(await emailedAt(theirs)).toBeNull()
      expect(await emailedAt(ok)).toEqual(now)
      expect(log).toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }

    now = new Date(now.getTime() + 5 * MINUTE)
    expect((await run([trouble, fine])).map((m) => m.to)).toContain(trouble.email)
    expect(await emailedAt(theirs)).toEqual(now)
  })
})

describe('startEmailUnread', () => {
  it('runs now and every 5 minutes, never twice at once, until stopped', async () => {
    vi.useFakeTimers()
    try {
      let runs = 0
      let finish = () => {}
      const stop = startEmailUnread(sql, async () => {}, APP_URL, () => {
        runs++
        return new Promise<void>((resolve) => (finish = resolve))
      })
      expect(runs).toBe(1)
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(runs).toBe(1)
      finish()
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(runs).toBe(2)
      finish()
      stop()
      await vi.advanceTimersByTimeAsync(15 * MINUTE)
      expect(runs).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
