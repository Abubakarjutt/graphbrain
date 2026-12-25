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
  await page.locator('tbody tr').nth(4).click()
  await button(page, 'Deactivate').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Keep active' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(299)
  await expect(page.locator('.ui-toast')).toContainText('deactivated')
  await expect(focusedRow(page)).toHaveCount(1)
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
