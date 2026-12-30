import { expect } from '@playwright/test'
import { signIn, test } from './device'
import { fillCompany, medians } from './perf'
import { createAdmin, createMember, sql } from './stack'
import { membershipOf } from './board'

const PROJECTS = 50
const ON_BOARD = 500
const OTHER_TASKS = 100
/** Proof 2's measured member: a member of 50 projects, the size that syncs first in about a second
 * (102 buckets, 5,000 tasks). Website holds 500 tasks, all assigned to the member; the other 49 hold
 * 100 tasks each that nobody has. Returns the id of Website. */
async function fillProjects(orgId: string, manager: string, member: string) {
  await sql.begin(async (tx) => {
    await tx`insert into projects (id, org_id, name, key, colour, created_by_membership_id)
      select gen_random_uuid(), ${orgId},
        case when n = 0 then 'Website' else 'Project ' || n end,
        case when n = 0 then 'WEB' else 'P' || n end,
        case when n = 0 then 'amber' else 'sky' end, ${manager}
      from generate_series(0, ${PROJECTS - 1}::int) n returning id, org_id`
    // The usual four statuses of every project: the same names, positions, colours and categories as board.ts.
    await tx`insert into project_statuses (id, org_id, project_id, name, category, colour, position)
      select gen_random_uuid(), p.org_id, p.id,
        unnest(array['To do', 'In progress', 'In review', 'Done']),
        unnest(array['not_started', 'in_progress', 'in_progress', 'finished']),
        unnest(array['stone', 'amber', 'sky', 'sage']),
        unnest(array['K', 'P', 'U', 'Z'])
      from projects p where p.org_id = ${orgId}`
    await tx`insert into project_members (id, org_id, project_id, membership_id, role)
      select gen_random_uuid(), p.org_id, p.id, ${manager}, 'manager' from projects p where p.org_id = ${orgId}`
    await tx`insert into project_members (id, org_id, project_id, membership_id, role)
      select gen_random_uuid(), p.org_id, p.id, ${member}, 'member' from projects p where p.org_id = ${orgId}`
    await tx`insert into tasks (id, org_id, project_id, title, status_id, position, created_by_membership_id, assignee_membership_id, number)
      select gen_random_uuid(), t.org_id, t.id, 'Task ' || g.n, s.id, 'V', ${manager},
        case when t.name = 'Website' then ${member}::uuid else null end, 0
      from (select p.*, row_number() over () as n from projects p where p.org_id = ${orgId}) t
      cross join lateral generate_series(1, case when t.name = 'Website' then ${ON_BOARD}::int else ${OTHER_TASKS}::int end) g(n)
      cross join lateral (select id from project_statuses ps where ps.project_id = t.id and ps.position = 'K') s
    `
    // Spread the tasks of Website over the four statuses, a quarter each.
    await tx`update tasks t set status_id = ps.id
      from (select project_id, row_number() over (partition by project_id order by id) as n, id from tasks where org_id = ${orgId}) r,
      project_statuses ps
      where t.project_id = ps.project_id and ps.position = substr('KPUZ'::text, (r.n % 4)::int + 1, 1) and r.id = t.id`
  })
  return (await sql`select id from projects where org_id = ${orgId} and name = 'Website'`)[0]!.id as string
}

test('with the data of proof 2, opens a board of 500 tasks and My tasks within 200 ms', async ({ device, browserName }) => {
  test.setTimeout(120_000) // the seed of 5,400 tasks goes through triggers
  const ann = await createAdmin('Acme')
  await fillCompany(ann)
  const person = await createMember(ann.orgId)
  await fillProjects(ann.orgId, await membershipOf(ann), await membershipOf(person))
  const context = await device()
  const start = Date.now()
  const page = await signIn(context, person)
  await expect(page.locator('nav a', { hasText: 'Website' })).toBeVisible()
  const firstSync = Date.now() - start
  // The board of Website and My tasks, by the side links, in turns.
  const times: Record<string, number[]> = { board: [], mine: [] }
  /** Press the side link and wait for the screen to show its first item, then a frame to paint it.
   * Polls with a timer, not requestAnimationFrame: the board of 500 tasks blocks the frame loop long
   * enough that rAF never fires, so a rAF wait would time out before the board appears. */
  const open = (press: string, wait: string) =>
    page.evaluate(
      async ([press, wait]) => {
        const start = performance.now()
        const [selector, text] = press!.split(' with text ')
        const target = [...document.querySelectorAll<HTMLElement>(selector!)].find((el) => !text || el.textContent === text)
        if (!target) throw new Error(`nothing to press: ${press}`)
        target.click()
        while (!document.querySelector(wait!) && performance.now() - start < 30_000) await new Promise((resolve) => setTimeout(resolve, 16))
        if (!document.querySelector(wait!)) throw new Error(`did not open: ${press}`)
        await new Promise((resolve) => requestAnimationFrame(resolve)) // painted
        return Math.round(performance.now() - start)
      },
      [press, wait],
    )
  for (let i = 0; i < 5; i += 1) {
    times.board!.push(await open('nav a with text Website', '[data-card]'))
    times.mine!.push(await open('nav a with text My tasks', '.group'))
  }
  console.log(browserName, JSON.stringify({ firstSync, times }))
  expect(firstSync).toBeLessThan(30_000)
  for (const [screen, time] of Object.entries(medians(times))) expect.soft(time, screen).toBeLessThan(200)
})