// @vitest-environment jsdom
import { encodeRow } from '@graphbrain/description'
import type { Editor } from '@tiptap/core'
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { setOnline, toast } from '../../../test/app'
import '../../../test/editor/person' // jsdom has no layout
import { projectApp, task, type Row } from '../../../test/projectApp'
import { syncStateStore } from '../../data/status'
import { docOf, fromText } from '../../editor/written'

// All files run at once, and the panel reads the database many times.
configure({ asyncUtilTimeout: 4000 })

const AT = '2026-12-01T09:00:00.000Z'
const mine = { number: 1, assignee_membership_id: 'me-o1' }
const TASKS: Row[] = [
  task('t1', 'Fix login', mine),
  task('t2', 'Write help', { number: 2, position: 'W', assignee_membership_id: 'bob' }),
  task('t3', 'Ship it', { number: 3, position: 'X' }),
  task('s1', 'Test the form', { number: 4, parent_id: 't1', status_id: 'web-done' }),
]
const encoded = (text: string) => encodeRow(Y.encodeStateAsUpdate(docOf(fromText(text, []))))
const written = (task_id: string, text: string, by: string | null = 'bob'): Row => [
  'task_updates',
  { id: `u-${task_id}`, org_id: 'o1', project_id: 'web', task_id, data: encoded(text), author_membership_id: by, created_at: AT },
]
const comment = (id: string, author_membership_id: string, body: string, more: Row[1] = {}): Row => [
  'comments',
  { id, org_id: 'o1', project_id: 'web', task_id: 't1', author_membership_id, body, mentions: '[]', created_at: AT, ...more },
]
const file = (id: string, name: string, uploader_membership_id = 'bob'): Row => [
  'attachments',
  { id, org_id: 'o1', project_id: 'web', task_id: 't1', uploader_membership_id, name, size: 2048, mime_type: 'text/plain', path: `o1/web/${id}`, created_at: AT },
]
const label = (id: string, name: string): Row => ['project_labels', { id, org_id: 'o1', project_id: 'web', name, colour: 'brick' }]

async function panel(id = 't1', options: Parameters<typeof projectApp>[1] = {}, path = '/p/WEB') {
  const app = await projectApp(`${path}/${id}`, { ...options, more: [...TASKS, ...(options.more ?? [])] })
  await waitFor(() => expect(screen.getByRole('complementary', { name: 'Task' }).getAttribute('aria-busy')).toBeNull())
  return { ...app, panel: () => within(screen.getByRole('complementary', { name: 'Task' })) }
}
const asManager = { on: 'manager', manages: 1 } as const
const editorOf = async (name: string) => {
  const element = await screen.findByRole('textbox', { name })
  return (element as unknown as { editor: Editor }).editor
}
const type = async (name: string, text: string) => {
  const editor = await editorOf(name)
  act(() => void editor.commands.insertContent(text))
}
let copied = ''
beforeEach(() => {
  copied = ''
  // user-event has a clipboard of its own, which it puts in place of this one.
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void (copied = text) } })
})
const history = (body: object) => ({ status: 200, body: { versions: [], lostText: [], ...body } })

describe('the panel of a task', () => {
  it('goes through the tasks, to a subtask and back, and closes', async () => {
    const { user, at, panel: aside } = await panel()
    expect(await aside().findByText('1 of 3')).toBeTruthy()
    await user.click(aside().getByRole('button', { name: 'Next task' }))
    expect(at.path).toBe('/c/halden-works/p/WEB/t2')
    await user.click(await aside().findByRole('button', { name: 'Previous task' }))
    await user.click(await aside().findByRole('button', { name: 'Test the form' }))
    expect(at.path).toBe('/c/halden-works/p/WEB/s1')
    await user.click(await aside().findByRole('button', { name: /WEB-1 Fix login/ }))
    expect(at.path).toBe('/c/halden-works/p/WEB/t1')
    await user.click(aside().getByRole('button', { name: 'Close panel' }))
    expect(at.path).toBe('/c/halden-works/p/WEB')
  })

  it('says when there is no such task here', async () => {
    const { user, at, panel: aside } = await panel('nothing')
    expect(await aside().findByRole('heading', { name: 'This task is not here' })).toBeTruthy()
    await user.click(aside().getByRole('button', { name: 'Close' }))
    expect(at.path).toBe('/c/halden-works/p/WEB')
  })

  it('takes the whole width and gives it back', async () => {
    const { user, panel: aside } = await panel()
    await user.click(aside().getByRole('button', { name: 'Use the whole width' }))
    expect(screen.getByRole('complementary', { name: 'Task' }).className).toContain('task-panel-wide')
    expect(aside().getByRole('button', { name: 'Back to the side' })).toBeTruthy()
  })

  it('renames with Enter, in one line, and takes back with Escape', async () => {
    const { user, stored, saved } = await panel()
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.type(title, 'Fix the login{Enter}')
    await stored("select title from tasks where id = 't1'", [{ title: 'Fix the login' }])
    await saved()
    expect(await screen.findByRole('link', { name: /Fix the login/ })).toBeTruthy()
    fireEvent.change(title, { target: { value: 'Two\nlines' } })
    expect((title as HTMLTextAreaElement).value).toBe('Two lines')
    await user.keyboard('{Escape}')
    expect((title as HTMLTextAreaElement).value).toBe('Fix the login')
    expect(screen.getByRole('complementary', { name: 'Task' })).toBeTruthy()
  })
})

describe('properties', () => {
  it('sets and removes the date', async () => {
    const { user, stored } = await panel()
    const due = await screen.findByRole('button', { name: 'Due: No date' })
    await user.click(due)
    const dialog = within(screen.getByRole('dialog', { name: 'Due date' }))
    fireEvent.change(dialog.getByLabelText('Another day'), { target: { value: '2027-03-04' } })
    await user.click(dialog.getByRole('button', { name: 'Set' }))
    await stored("select due_date as due from tasks where id = 't1'", [{ due: '2027-03-04' }])
    const now = await screen.findByRole('button', { name: /^Due: .*Mar 4/ })
    expect(document.activeElement).toBe(now)
    await user.click(now)
    await user.click(screen.getByRole('button', { name: 'No date' }))
    await stored("select due_date as due from tasks where id = 't1'", [{ due: null }])
  })

  it('changes status by its menu', async () => {
    const { user, stored } = await panel()
    await user.click(await screen.findByRole('button', { name: 'Status: To do' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'Done' }))
    await stored("select status_id as status from tasks where id = 't1'", [{ status: 'web-done' }])
    expect(await screen.findByRole('button', { name: 'Status: Done' })).toBeTruthy()
  })

  it('puts labels on and off at once', async () => {
    const { user, stored } = await panel('t1', { more: [label('l1', 'Bug'), label('l2', 'Shop')] })
    await user.click(await screen.findByRole('button', { name: 'Labels: None' }))
    await user.click(screen.getByRole('checkbox', { name: 'Shop' }))
    await user.click(screen.getByRole('checkbox', { name: 'Bug' }))
    await stored("select label_id as l from task_labels where task_id = 't1' order by l", [{ l: 'l1' }, { l: 'l2' }])
    await user.click(screen.getByRole('checkbox', { name: 'Shop' }))
    await stored("select label_id as l from task_labels where task_id = 't1' order by l", [{ l: 'l1' }])
  })

  it('has no labels on a subtask', async () => {
    await panel('s1')
    await screen.findByRole('button', { name: /^Status/ })
    expect(screen.queryByRole('button', { name: /^Labels/ })).toBeNull()
  })
})

describe('what a person may not change', () => {
  it('is only to read, and says why', async () => {
    const { user } = await panel('t2')
    expect(await screen.findByText(/Bob Ray.*You can comment, attach files and mention people\./)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect((await screen.findByRole('textbox', { name: 'Description' })).getAttribute('aria-readonly')).toBe('true')
    const status = screen.getByRole('button', { name: 'Status: To do' })
    expect(status.getAttribute('aria-disabled')).toBe('true')
    await user.click(status)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('can be picked up when it is nobody’s', async () => {
    const { user, stored } = await panel('t3')
    await user.click(await screen.findByRole('button', { name: 'Pick up' }))
    await stored("select assignee_membership_id as who from tasks where id = 't3'", [{ who: 'me-o1' }])
    expect(await toast('WEB-3 is yours')).toBeTruthy()
    expect(await screen.findByRole('textbox', { name: 'Title' })).toBeTruthy()
  })

  it('can be picked up by a manager too', async () => {
    const { user, stored } = await panel('t3', asManager)
    await user.click(await screen.findByRole('button', { name: 'Pick up' }))
    await stored("select assignee_membership_id as who from tasks where id = 't3'", [{ who: 'me-o1' }])
    expect(await toast('WEB-3 is yours')).toBeTruthy()
  })

  it('is everything in an archived project, also for a manager', async () => {
    const old = task('o1t', 'Old one', { ...mine, project_id: 'old', status_id: 'old-todo' })
    const status: Row = ['project_statuses', { id: 'old-todo', org_id: 'o1', project_id: 'old', name: 'To do', category: 'not_started', colour: 'stone', position: 'V' }]
    const { panel: aside } = await panel('o1t', { more: [old, status] }, '/p/OLD')
    expect(await aside().findByText('This project is archived. Nothing in it can change.', { selector: '.panel-note span' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Attach a file' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('deleting', () => {
  it('is at once for a manager, with a way back', async () => {
    const { user, at, stored } = await panel('t1', asManager)
    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete task' }))
    await toast('WEB-1 moved to the bin')
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WEB'))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await stored('select id from tasks where deleted_at is not null', [])
  })

  it('asks others first', async () => {
    const { user, stored } = await panel('n1', { more: [task('n1', 'My own', { number: 9, created_by_membership_id: 'me-o1' })] })
    await user.click(await screen.findByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete task' }))
    expect(await screen.findByRole('heading', { name: 'Delete this task?' })).toBeTruthy()
    await stored('select id from tasks where deleted_at is not null', [])
    await user.click(screen.getByRole('button', { name: 'Delete task' }))
    await stored('select id from tasks where deleted_at is not null', [{ id: 'n1' }])
  })

  it('says why not', async () => {
    const { user } = await panel('t1')
    await user.click(await screen.findByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Delete task' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('You can delete tasks you created that nobody else has worked on.', { selector: '.menu-why' })).toBeTruthy()
  })

  it('shows one in the bin with a way back for managers', async () => {
    const { user, stored } = await panel('b1', { ...asManager, more: [task('b1', 'Binned', { ...mine, deleted_at: AT })] })
    expect(await screen.findByText(/This task is in the bin\. Restore it/, { selector: '.panel-note span' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Restore task' }))
    await stored('select id from tasks where deleted_at is not null', [])
  })
})

describe('the description', () => {
  it('is stored as it is typed, and says who edited it', async () => {
    const { stored, bring } = await panel()
    await type('Description', 'Hello')
    await stored("select author_membership_id as who from task_updates where task_id = 't1'", [{ who: 'me-o1' }])
    expect(await screen.findByText('You edited this just now')).toBeTruthy()
    await bring(['task_updates', { ...written('t1', 'From Bob')[1], id: 'later', created_at: new Date().toISOString() }])
    await waitFor(async () => expect((await editorOf('Description')).getText()).toContain('From Bob'))
  })

  it('shows what others wrote to somebody who can only read', async () => {
    await panel('t2', { more: [written('t2', 'Read me')] })
    await waitFor(async () => expect((await screen.findByRole('textbox', { name: 'Description' })).textContent).toContain('Read me'))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })
})

describe('earlier versions', () => {
  const VERSIONS = [
    { id: 'v2', at: AT, authorMembershipIds: ['bob', 'me-o1'] },
    { id: 'v1', at: '2026-11-30T09:00:00.000Z', authorMembershipIds: ['gone'] },
  ]
  const LOST = { id: 'x1', at: AT, authorMembershipId: null, text: 'Ask the bank', line: null }
  const open = async (list: object, options: Parameters<typeof projectApp>[1] = {}) => {
    const app = await panel('t1', { ...options, more: [written('t1', 'It stays')] })
    app.backend.api = ({ method, path }) =>
      method === 'DELETE'
        ? { status: 204 }
        : path.endsWith('/history')
          ? history(list)
          : path.endsWith('/v2')
            ? { status: 200, body: { ...VERSIONS[0], data: encoded('It stays\nIt went') } }
            : { status: 404, body: { code: 'not_found', message: 'That version is gone.' } }
    return app
  }

  it('marks what is no longer there, and copies it', async () => {
    const { user } = await open({ versions: VERSIONS })
    await user.click(await screen.findByRole('button', { name: 'Earlier versions' }))
    const text = within(await screen.findByRole('region', { name: 'Text of this version' }))
    expect((await text.findByText('It went')).closest('del')).toBeTruthy()
    expect(text.getByText('It stays').closest('del')).toBeNull()
    expect(text.getByText(/Edited by Bob Ray, You\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Missing text/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Purge history…' })).toBeNull()
  })

  it('loads the list again when a version was removed', async () => {
    const { user, backend } = await open({ versions: VERSIONS })
    await user.click(await screen.findByRole('button', { name: 'Earlier versions' }))
    await screen.findByText('It went')
    backend.api = () => history({ versions: [VERSIONS[0]] })
    const before = backend.api
    backend.api = (request) => (request.path.endsWith('/v1') ? { status: 404, body: { code: 'not_found', message: 'Gone' } } : before(request))
    await user.click(screen.getByRole('button', { name: /Somebody/ }))
    expect(await screen.findByText(/That version was removed in the meantime\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Somebody/ })).toBeNull()
  })

  it('shows a server problem, and tries again', async () => {
    const { user, backend } = await open({ versions: VERSIONS })
    const good = backend.api
    backend.api = (request) =>
      request.path.endsWith('/v2') ? { status: 500, body: { code: 'internal', message: 'Something broke.' } } : good(request)
    await user.click(await screen.findByRole('button', { name: 'Earlier versions' }))
    const alert = await screen.findByRole('alert')
    backend.api = good
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('It went')).toBeTruthy()
  })

  it('has missing text only when there is some', async () => {
    const { user } = await open({ versions: VERSIONS, lostText: [LOST] })
    await user.click(await screen.findByRole('button', { name: 'Missing text' }, { timeout: 3000 }))
    const missing = within(await screen.findByRole('region', { name: 'Missing text' }))
    expect(missing.getByText('Ask the bank')).toBeTruthy()
    expect(missing.getByText(/Written by somebody/)).toBeTruthy()
  })

  it('is purged by an admin after a question, and shows when that fails', async () => {
    const { user, backend } = await open({ versions: VERSIONS }, { role: 'admin' })
    await user.click(await screen.findByRole('button', { name: 'Earlier versions' }))
    await user.click(await screen.findByRole('button', { name: 'Purge history…' }))
    const good = backend.api
    backend.api = (request) =>
      request.method === 'DELETE' ? { status: 500, body: { code: 'internal', message: 'Something broke.' } } : good(request)
    await user.click(screen.getByRole('button', { name: 'Purge history' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    backend.api = (request) => (request.method === 'DELETE' ? { status: 204 } : history({}))
    await user.click(screen.getByRole('button', { name: 'Purge history' }))
    expect(await screen.findByText('No earlier versions yet')).toBeTruthy()
  })

  it('needs a connection and says so', async () => {
    await open({ versions: VERSIONS })
    act(() => setOnline(false))
    const button = await screen.findByRole('button', { name: 'Earlier versions' })
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'))
  })

  it('is nothing that a guest sees or asks for', async () => {
    const { backend } = await open({ versions: VERSIONS, lostText: [LOST] }, { role: 'guest' })
    await screen.findByText(/Bob edited this/)
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(screen.queryByRole('button', { name: 'Earlier versions' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
    expect(backend.requests.filter(({ path }) => path.includes('history'))).toEqual([])
  })
})

describe('subtasks', () => {
  it('are added one after the other, and Escape closes the field only', async () => {
    const { user, stored } = await panel()
    await user.click(await screen.findByRole('button', { name: 'Add a subtask' }))
    const field = screen.getByRole('textbox', { name: 'Title of the subtask' })
    expect(document.activeElement).toBe(field)
    await user.type(field, 'Ask Bob{Enter}')
    await stored("select title from tasks where parent_id = 't1' order by title", [{ title: 'Ask Bob' }, { title: 'Test the form' }])
    await waitFor(() => expect((field as HTMLInputElement).value).toBe(''))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Title of the subtask' })).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Task' })).toBeTruthy()
  })

  it('change status from the list', async () => {
    const { user, stored } = await panel()
    await user.click(await screen.findByRole('button', { name: 'Status of Test the form: Done' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'To do' }))
    await stored("select status_id as status from tasks where id = 's1'", [{ status: 'web-todo' }])
  })
})

describe('files', () => {
  it('are attached and removed after a question', async () => {
    const { user, stored } = await panel()
    await user.upload(await screen.findByLabelText('Files to attach'), new File(['abc'], 'notes.txt', { type: 'text/plain' }))
    await stored('select name from attachments', [{ name: 'notes.txt' }])
    await user.click(await screen.findByRole('button', { name: 'Remove notes.txt' }))
    await user.click(screen.getByRole('button', { name: 'Remove file' }))
    await stored('select name from attachments', [])
  })

  it('of others can be removed only by them or a manager, and names are made safe', async () => {
    await panel('t1', { more: [file('f1', 'pay\u202Efdp.exe')] })
    const remove = await screen.findByRole('button', { name: /^Remove pay/ })
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    expect(remove.getAttribute('aria-label')).not.toContain('\u202E')
  })

  it('can be dropped anywhere on the task', async () => {
    const { stored } = await panel()
    const target = await screen.findByRole('heading', { name: 'Files' })
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'drop.txt')] }
    fireEvent.dragOver(target, { dataTransfer })
    expect(screen.getByText('Drop to attach')).toBeTruthy()
    fireEvent.drop(target, { dataTransfer })
    await stored('select name from attachments', [{ name: 'drop.txt' }])
  })

  it('that were refused say why, and can be tried again or removed', async () => {
    const [, row] = file('f2', 'big.txt')
    const { uploader_membership_id: _, ...pending } = row
    const { user, stored } = await panel('t1', { more: [['pending_files', { ...pending, error: 'It is not the file it was.' }]] })
    expect(await screen.findByText('Not uploaded. It is not the file it was.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Upload big.txt again' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Remove big.txt' }))
    await user.click(screen.getByRole('button', { name: 'Remove file' }))
    await stored('select id from pending_files where dismissed_at is null', [])
  })
})

describe('comments', () => {
  it('are sent, and what is typed for one task stays when another is opened', async () => {
    const { user, stored, panel: aside } = await panel()
    await type('Comment', 'First')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await stored('select body, author_membership_id as who from comments', [{ body: 'First', who: 'me-o1' }])
    await waitFor(async () => expect((await editorOf('Comment')).getText()).toBe(''))
    await type('Comment', 'Half a')
    await user.click(aside().getByRole('button', { name: 'Next task' }))
    await screen.findByText(/Bob Ray.*You can comment/)
    expect((await editorOf('Comment')).getText()).toBe('')
    await user.click(aside().getByRole('button', { name: 'Previous task' }))
    await waitFor(async () => expect((await editorOf('Comment')).getText()).toBe('Half a'))
  })

  it('are edited by their author, and deleted after a question', async () => {
    const { user, stored } = await panel('t1', { more: [comment('c1', 'me-o1', 'Old'), comment('c2', 'bob', 'Bob’s')] })
    expect(await screen.findAllByRole('button', { name: 'Edit comment' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Edit comment' }))
    await type('Edit comment', ' new')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect(await screen.findByText('edited')).toBeTruthy())
    expect(await screen.findByText(/Old new|new\s*Old/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Delete comment' }))
    await user.click(screen.getAllByRole('button', { name: 'Delete comment' }).at(-1)!)
    await stored("select body from comments where id = 'c1' and deleted_at is null", [])
    expect(await screen.findByText(/Ann Lee: comment deleted/)).toBeTruthy()
  })

  it('are beside the history of the task', async () => {
    const event: Row = ['task_events', { id: 'e1', org_id: 'o1', project_id: 'web', task_id: 't1', actor_membership_id: 'bob', field: 'priority', old_value: 'none', new_value: 'high', at: AT }]
    const { user } = await panel('t1', { more: [event] })
    await user.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByText(/created this task/)
    const texts = screen.getAllByRole('listitem').map((item) => item.textContent)
    expect(texts).toContainEqual(expect.stringMatching(/Mia Stone created this task/))
    expect(texts).toContainEqual(expect.stringMatching(/Bob Ray changed the priority from No priority to High/))
  })
})

describe('a change that was refused', () => {
  it('says so in the panel, with the text to copy', async () => {
    const ops = [{ op: 'PUT', table: 'comments', id: 'c9', data: { task_id: 't1', project_id: 'web', body: 'A long thought about it', mentions: '[]' } }]
    const { user } = await panel('t1', {
      more: [['write_rejections', { id: 'r1', user_id: 'ann', org_id: 'o1', client_tx_id: 'x', reason_code: 'forbidden', message: 'No', payload: JSON.stringify({ ops }), created_at: AT }]],
    })
    const aside = within(screen.getByRole('complementary', { name: 'Task' }))
    expect(await aside.findByText('A long thought about it')).toBeTruthy()
    await user.click(aside.getByRole('button', { name: 'Copy text' }))
    await toast('Text copied')
    await user.click(aside.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(aside.queryByText('A long thought about it')).toBeNull())
  })

  it('is a click away from the list of problems', async () => {
    const ops = [{ op: 'PATCH', table: 'tasks', id: 's1', data: { title: 'Try the form' } }]
    const { user, at } = await panel('t2', {
      more: [['write_rejections', { id: 'r1', user_id: 'ann', org_id: 'o1', client_tx_id: 'x', reason_code: 'forbidden', message: 'No', payload: JSON.stringify({ ops }), created_at: AT }]],
    })
    act(() => syncStateStore.set({ kind: 'attention', count: 1 }))
    await user.click(await screen.findByRole('button', { name: 'Needs attention' }))
    await user.click(await screen.findByRole('button', { name: 'Open task' }))
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WEB/s1'))
  })
})

describe('copying', () => {
  it('has the address of the task', async () => {
    const { user } = await panel()
    const spy = vi.fn(async (_: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: spy } })
    await user.click(await screen.findByRole('button', { name: 'Copy link' }))
    await toast('Link copied')
    expect(spy).toHaveBeenCalledWith('http://localhost:3000/c/halden-works/p/WEB/t1')
    expect(copied).toBe('')
  })
})
