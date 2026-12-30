import { expect } from '@playwright/test'
import { membershipOf, seedProject } from './board'
import { signIn, test } from './device'
import { createAdmin } from './stack'
import { description, panel } from './taskPanel'

// The Content Security Policy that hosts of the web app are asked for, see e2e/site.ts.
test('the editor needs nothing that the policy forbids', async ({ device }) => {
  const ann = await createAdmin('Acme')
  const { tasks } = await seedProject(ann.orgId, await membershipOf(ann), [], [{ title: 'Fix login' }])
  const context = await device()
  await context.addInitScript(() => {
    const blocked: string[] = []
    Object.assign(window, { blocked })
    document.addEventListener('securitypolicyviolation', (e) =>
      blocked.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`),
    )
  })
  const page = await signIn(context, ann)
  await page.goto(`/c/test-${ann.orgId}/p/WEB/${tasks[0]}`)
  await description(page).click()
  await page.keyboard.type('One ')
  await panel(page).getByRole('button', { name: 'Bold' }).click()
  await page.keyboard.type('bold')
  await expect(description(page).locator('strong')).toHaveText('bold')
  await panel(page).getByRole('button', { name: 'Checklist' }).click()
  await expect(description(page).getByRole('checkbox')).toBeVisible()
  // The page's own styles are there: spaces at the end of a line stay.
  expect(await description(page).evaluate((el) => getComputedStyle(el).whiteSpace)).toContain('break-spaces')
  // The editor's own features ask the policy for nothing it does not already allow.
  expect(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked)).toEqual([])
})

// Bold and italic that other editors, Google Docs for one, carry only as an inline style. The policy's
// style-src 'self' empties el.style, so the paste has to read the style attribute itself to keep them.
test('pasted emphasis stays when the policy blocks inline styles', async ({ device }) => {
  const ann = await createAdmin('Acme')
  const { tasks } = await seedProject(ann.orgId, await membershipOf(ann), [], [{ title: 'Fix login' }])
  const context = await device()
  const page = await signIn(context, ann)
  await page.goto(`/c/test-${ann.orgId}/p/WEB/${tasks[0]}`)
  await description(page).click()
  await page.keyboard.type('Start ')
  await description(page).evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/html', '<p><span style="font-weight:700">fat</span> <span style="font-style:italic">slanted</span></p>')
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
    // Firefox ignores the clipboardData given to the constructor, so the event carries it directly.
    Object.defineProperty(event, 'clipboardData', { value: data })
    el.dispatchEvent(event)
  })
  await expect(description(page).locator('strong', { hasText: 'fat' })).toBeVisible()
  await expect(description(page).locator('em', { hasText: 'slanted' })).toBeVisible()
})