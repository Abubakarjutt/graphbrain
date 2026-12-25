import { expect, test, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const focusedRow = (page: Page) => page.locator('tbody tr:focus')
const panel = (page: Page) => page.getByRole('complementary', { name: 'Person details' })

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

async function openPeople(page: Page) {
  await button(page, 'Go to people').click()
  await expect(page.locator('tbody tr')).toHaveCount(300)
}

test('Dialog keeps Tab inside and gives focus back on Escape', async ({ page, browserName }) => {
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab' // Safari's own Tab skips buttons
  await openPeople(page)
  await button(page, 'Invite').focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Invite people' })
  await expect(dialog.getByLabel('Email addresses')).toBeFocused()
  const seen = new Set<string>()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(tab)
    const at = await page.evaluate(() => {
      const el = document.activeElement
      return el?.closest('dialog') ? el.tagName + (el.getAttribute('aria-label') ?? el.textContent) : 'outside'
    })
    seen.add(at)
  }
  expect(seen).not.toContain('outside')
  expect(seen.size).toBe(5)
  await dialog.getByLabel('Role').focus() // nothing here has a tip, which would take the Escape
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button(page, 'Invite')).toBeFocused()
})

test('Dialog closes on Escape after a click on its text, and on a press outside', async ({ page }) => {
  await openPeople(page)
  await button(page, 'Invite').click()
  await page.getByText('They get an email').click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(page, 'Invite').click()
  await page.mouse.click(5, 400)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the list and its panel work by keyboard alone', async ({ page }) => {
  await openPeople(page)
  await page.locator('tbody tr').first().focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(panel(page)).toContainText('2 of 300')
  await expect(focusedRow(page)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(panel(page)).toContainText('3 of 300')
  await page.keyboard.press('Enter')
  await expect(panel(page).getByRole('heading')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  await expect(focusedRow(page)).toHaveCount(1)
  expect(await focusedRow(page).evaluate((r) => (r as HTMLTableRowElement).sectionRowIndex)).toBe(2)

  await page.keyboard.press('End')
  await expect(focusedRow(page)).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  // Not hidden under the sticky header.
  const [row, head] = [await focusedRow(page).boundingBox(), await page.locator('thead').boundingBox()]
  expect(row!.y).toBeGreaterThanOrEqual(head!.y + head!.height - 1)
})

test('focus returns to the list when the open person is removed', async ({ page }) => {
  await openPeople(page)
  const next = await page.locator('tbody tr').nth(5).getAttribute('data-id')
  await page.locator('tbody tr').nth(4).click()
  await button(page, 'Deactivate').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Keep active' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(299)
  await expect(page.locator('.ui-toast')).toContainText('deactivated')
  await expect(focusedRow(page)).toHaveAttribute('data-id', next!)
})

test('cancelling a dialog goes back to its button', async ({ page }) => {
  await openPeople(page)
  await page.locator('tbody tr').nth(4).click()
  await button(page, 'Deactivate').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter') // Keep active
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Deactivate')).toBeFocused()
})

test('a focused row stays in view when it is sorted elsewhere, but only if it was in view', async ({ page }) => {
  await openPeople(page)
  const rename = (name: string) =>
    page.evaluate((name) => {
      const id = (document.activeElement as HTMLElement).dataset.id
      window.setPeople((all) => all.map((p) => (p.id === id ? { ...p, name } : p)))
    }, name)
  const scroller = page.locator('.ui-table-scroll')
  await page.locator('tbody tr').first().focus()
  await rename('Zz')
  await expect(page.locator('tbody tr').last()).toContainText('Zz')
  await expect(focusedRow(page)).toContainText('Zz')
  await expect(focusedRow(page)).toBeInViewport({ ratio: 1 })

  await scroller.evaluate((el) => el.scrollTo(0, 0))
  await expect(focusedRow(page)).not.toBeInViewport()
  await rename('Zzz')
  await expect(focusedRow(page)).toContainText('Zzz')
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0)
})

test('a toast is above an open dialog', async ({ page }) => {
  await openPeople(page)
  await button(page, 'Invite').click()
  await page.evaluate(() => window.toast('Copied'))
  const toast = page.locator('.ui-toast')
  await expect(toast).toBeInViewport({ ratio: 1 })
  expect(await toast.evaluate((el) => el.matches(':popover-open'))).toBe(true)
  await expect(page.locator('dialog [aria-live]')).toHaveText('Copied')
})

test('a filter that is on keeps its border under the pointer', async ({ page }) => {
  await openPeople(page)
  const border = () => button(page, 'Filter').evaluate((el) => getComputedStyle(el).borderTopColor)
  await button(page, 'Filter').click()
  await page.mouse.move(0, 0)
  const on = await border()
  await button(page, 'Filter').hover()
  expect(await border()).toBe(on)
})

test('the columns and hints follow the width of the list', async ({ page }) => {
  await openPeople(page)
  const title = () => page.getByRole('columnheader', { name: 'Title' }).evaluate((el) => el.clientWidth / el.closest('table')!.clientWidth)
  const share = async (width: number) => {
    await page.setViewportSize({ width, height: 700 })
    return Math.round((await title()) * 100)
  }
  expect([await share(1200), await share(900), await share(700)]).toEqual([20, 23, 26])
  await expect(page.locator('.ui-hints')).toContainText('300 people')
  await expect(page.locator('.ui-hints')).toContainText('Move')
  await page.setViewportSize({ width: 600, height: 700 })
  await expect(page.getByText('300 people')).toBeHidden()
})

test('an unavailable button says why', async ({ page }) => {
  await openPeople(page)
  await button(page, 'Change role').hover()
  await expect(page.getByRole('tooltip')).toHaveText("You're offline. Changing a role needs a connection.")
  await expect(page.getByRole('tooltip')).toBeInViewport({ ratio: 1 })
})

test('everything that takes focus shows it', async ({ page }) => {
  await openPeople(page)
  await page.locator('tbody tr').first().focus()
  await page.keyboard.press('Enter')
  const ring = () =>
    page.evaluate(() => {
      const el = document.activeElement!
      const style = getComputedStyle(el.matches('tr') ? el.firstElementChild! : el)
      return el.matches('tr') ? style.boxShadow !== 'none' : style.outlineStyle !== 'none' && style.outlineWidth !== '0px'
    })
  expect(await ring()).toBe(true)
  await page.keyboard.press('ArrowDown')
  expect(await ring()).toBe(true)
  for (const target of [button(page, 'Next person'), button(page, 'Edit'), page.getByLabel('Full name'), button(page, 'Title')]) {
    await target.focus()
    expect(await ring()).toBe(true)
  }
  await button(page, 'Go to departments').press('Enter')
  await page.getByRole('treeitem').first().focus()
  await page.keyboard.press('ArrowDown')
  expect(await ring()).toBe(true)
})

test('a list of 300 people opens within the 200 ms screen budget', async ({ page }, info) => {
  const measure = (action: string) =>
    page.evaluate(async (action) => {
      const start = performance.now()
      if (action === 'open') {
        const go = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Go to people')!
        go.click()
      } else {
        const key = action === 'panel' ? 'Enter' : 'ArrowDown'
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      }
      // After the frame that contains the change.
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
      return performance.now() - start
    }, action)

  const times = { open: await measure('open'), panel: 0, move: 0 }
  await expect(page.locator('tbody tr')).toHaveCount(300)
  await page.locator('tbody tr').first().focus()
  times.panel = await measure('panel')
  await expect(panel(page)).toBeVisible()
  times.move = await measure('move')
  console.log(info.project.name, JSON.stringify(times))
  expect(Math.max(...Object.values(times))).toBeLessThan(200)
})

test('narrow windows drop columns instead of scrolling sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await openPeople(page)
  await expect(page.getByRole('columnheader')).toHaveText(['Name', 'Role', 'Open'])
  expect(await page.locator('.ui-table-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('focus stays in the list when its last person goes', async ({ page }) => {
  await openPeople(page)
  await page.locator('tbody tr').first().focus()
  await page.evaluate(() => window.setPeople(() => []))
  await expect(page.getByRole('group', { name: 'People' })).toBeFocused()
  await expect(page.getByRole('heading', { name: 'No active people' })).toBeVisible()
})

test("a caller's own form in a dialog does not submit the panel around it", async ({ page }) => {
  await openPeople(page)
  await page.locator('tbody tr').first().click()
  await button(page, 'Edit').click()
  await page.getByRole('textbox', { name: 'Note' }).press('Enter')
  // The panel's own message would have replaced this one.
  await expect(page.locator('.ui-toast')).toHaveText('Note saved')
  await page.keyboard.press('Escape')
  await page.getByLabel('Full name').press('Enter')
  await expect(page.locator('.ui-toast')).toContainText('Panel saved')
})

test('a row that a dialog gave focus back to can be removed without losing focus', async ({ page }) => {
  await openPeople(page)
  const id = (n: number) => page.locator('tbody tr').nth(n).getAttribute('data-id')
  const [third, fourth] = [await id(2), await id(3)]
  await page.locator('tbody tr').nth(2).focus()
  await page.evaluate(() => window.invite())
  await expect(page.getByLabel('Email addresses')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(focusedRow(page)).toHaveAttribute('data-id', third!)
  await page.evaluate((gone) => window.setPeople((all) => all.filter((p) => p.id !== gone)), third)
  await expect(focusedRow(page)).toHaveAttribute('data-id', fourth!)
})
