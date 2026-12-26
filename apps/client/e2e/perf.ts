import { expect, type Page } from '@playwright/test'
import { addPeople, sql, type Person } from './stack'
import { goTo } from './steps'

export const PEOPLE = 300
const DEPARTMENTS = 50
const AUDIT_EVENTS = 2000

/** Gives the company of an admin the size that stage 1 is built for: section 12 of its spec. */
export async function fillCompany({ orgId }: Person) {
  const ids = await addPeople(
    orgId,
    Array.from({ length: PEOPLE - 1 }, (_, i) => ({ name: `Person ${String(i).padStart(3, '0')}`, title: `Title ${i % 40}` })),
  )
  // Five at the top, and the others inside them. Everybody has a manager and is in two.
  await sql`with made as (
      insert into departments (id, org_id, name, lead_membership_id)
      select gen_random_uuid(), ${orgId}, 'Department ' || lpad(n::text, 2, '0'), (${ids}::uuid[])[n]
      from generate_series(1, ${DEPARTMENTS}) n returning id, org_id)
    insert into department_members (id, org_id, department_id, membership_id)
    select gen_random_uuid(), d.org_id, d.id, m.id from (select *, row_number() over () as n from made) d
    join (select id, row_number() over (order by id) as n from unnest(${ids}::uuid[]) id) m
      on d.n in (m.n % ${DEPARTMENTS} + 1, (m.n + 7) % ${DEPARTMENTS} + 1)`
  await sql`update departments d set parent_id = p.id from departments p
    where d.org_id = ${orgId} and p.org_id = d.org_id and right(d.name, 2)::int > 5
      and right(p.name, 2)::int = right(d.name, 2)::int % 5 + 1`
  await sql`update memberships set manager_membership_id = (${ids}::uuid[])[1]
    where org_id = ${orgId} and id <> (${ids}::uuid[])[1]`
  await sql`insert into audit_events (org_id, action, entity, entity_id, before, after)
    select ${orgId}, 'update', 'memberships', m.id, to_jsonb(m) - 'deactivated_at', to_jsonb(m) - 'deactivated_at' || '{"title": "Other"}'
    from generate_series(1, ${Math.ceil(AUDIT_EVENTS / PEOPLE)}), memberships m where m.org_id = ${orgId}`
}

/** Milliseconds from the click until the screen is painted, for `rounds` rounds through every screen. */
export async function timeScreens(page: Page, rounds = 5) {
  await goTo(page, 'People')
  await expect(page.getByRole('row')).toHaveCount(PEOPLE + 1)
  const time = (press: string, item: string) =>
    page.evaluate(
      async ([press, item]) => {
        const frame = () => new Promise(requestAnimationFrame)
        const start = performance.now()
        if (press!.startsWith('/')) {
          // No link leads there while everything is synced.
          history.pushState(null, '', location.pathname.split('/').slice(0, 3).join('/') + press)
          dispatchEvent(new PopStateEvent('popstate'))
        } else {
          const [selector, text] = press!.split(' with text ')
          const target = [...document.querySelectorAll<HTMLElement>(selector!)].find((el) => !text || el.textContent === text)
          if (!target) throw new Error(`nothing to press: ${press}`)
          target.click()
        }
        while (!document.querySelector(item!)) {
          if (performance.now() - start > 10_000) throw new Error(`did not open: ${press}`)
          await frame()
        }
        await frame()
        await new Promise((resolve) => setTimeout(resolve)) // painted
        return Math.round(performance.now() - start)
      },
      [press, item],
    )
  // In the order in which they are opened. The last row of a list counts, not the first.
  const screens: [string, string, string][] = [
    ['Home', 'nav a with text Home', '.home-name'],
    ['People', 'nav a with text People', `[role=grid] tbody tr:nth-child(${PEOPLE})`],
    ['Person', '[role=grid] tbody tr:nth-child(150)', '.ui-panel .facts'],
    ['Departments', 'nav a with text Departments', `[role=treeitem]:nth-child(${DEPARTMENTS})`],
    ['Department', '[role=treeitem]:nth-child(20)', '.ui-panel .people li:nth-child(10)'],
    ['Company settings', 'nav a with text Settings', '.settings input'],
    ['Audit log', 'nav a with text Audit log', '[role=grid] tbody tr:nth-child(200)'],
    ['Unsynced changes', '/unsynced', '.unsynced'],
    ['Search', 'nav button.search', '.palette-option'],
  ]
  const times: Record<string, number[]> = Object.fromEntries(screens.map(([name]) => [name, []]))
  for (let i = 0; i < rounds; i += 1) {
    for (const [name, press, item] of screens) times[name]!.push(await time(press, item))
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  return times
}

/** The middle one of the times of each screen, so that a hiccup of the computer does not count. */
export const medians = (times: Record<string, number[]>) =>
  Object.fromEntries(Object.entries(times).map(([name, all]) => [name, all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)]!]))
