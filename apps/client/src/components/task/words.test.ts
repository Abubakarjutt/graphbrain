import { expect, it } from 'vitest'
import { editedBy, eventWords, sizeText, timeOf, typeOf } from './words'

const NOW = Date.parse('2027-01-12T12:00:00')
const at = (time: string) => new Date(time).toISOString()
const names = (id: string) => ({ yuki: 'Yuki Mori', idris: 'Idris Bah', mia: 'Mia Stone' })[id]

it('says when something was, shorter the closer it is', () => {
  expect(timeOf(null, NOW)).toBe('Just now')
  expect(timeOf(at('2027-01-12T11:59:30'), NOW)).toBe('Just now')
  expect(timeOf(at('2027-01-12T10:42:00'), NOW)).toBe('10:42 AM')
  expect(timeOf(at('2027-01-11T10:42:00'), NOW)).toBe('Jan 11, 10:42 AM')
  expect(timeOf(at('2026-01-11T10:42:00'), NOW)).toBe('Jan 11, 2026, 10:42 AM')
})

it('names those who edited last', () => {
  const by = (...rows: [id: string, at: string | null][]) =>
    editedBy(rows.map(([id, when]) => ({ id, at: when && at(when) })), { me: 'me', nameOf: names, now: NOW })
  expect(by()).toBeNull()
  expect(by(['yuki', '2027-01-12T10:42:00'])).toBe('Yuki edited this at 10:42 AM')
  expect(by(['idris', '2027-01-12T09:00:00'], ['yuki', '2027-01-12T10:42:00'], ['mia', '2027-01-02T09:00:00'])).toBe(
    'Yuki and Idris edited this at 10:42 AM',
  )
  expect(by(['yuki', '2027-01-05T09:00:00'])).toBe('Yuki edited this on Jan 5')
  expect(by(['yuki', '2027-01-05T09:00:00'], ['me', null])).toBe('You edited this just now')
  expect(by(['x', '2027-01-12T10:42:00'])).toBe('Somebody edited this at 10:42 AM')
  expect(by(['yuki', '2027-01-12T10:42:00'], ['idris', '2027-01-12T10:40:00'], ['mia', '2027-01-12T10:30:00'])).toBe(
    'Yuki and 2 others edited this at 10:42 AM',
  )
})

it('tells what was changed in a task', () => {
  const words = (field: string, was: string | null, becomes: string | null) => {
    const { did, from, to } = eventWords(field, was, becomes, '2027-01-12')
    return [did, from && `from ${from}`, to && `to ${to}`].filter(Boolean).join(' ')
  }
  expect(words('status', 'To do', 'Done')).toBe('changed the status from To do to Done')
  expect(words('assignee', null, 'Yuki Mori')).toBe('changed the assignee from No one to Yuki Mori')
  expect(words('priority', 'none', 'high')).toBe('changed the priority from No priority to High')
  expect(words('due_date', null, '2027-01-14')).toBe('changed the due date from No date to Jan 14')
  expect(words('title', 'a', 'b')).toBe('changed the title from a to b')
  expect(words('labels', null, 'Bug')).toBe('added the label Bug')
  expect(words('labels', 'Bug', null)).toBe('removed the label Bug')
  expect(words('deleted', 'false', 'true')).toBe('moved this task to the bin')
  expect(words('deleted', 'true', 'false')).toBe('restored this task from the bin')
  expect(words('description', null, null)).toBe('edited the description')
  expect(words('something_new', 'a', 'b')).toBe('changed this task')
})

it('shows sizes and types of files', () => {
  expect([0, 900, 1536, 320 * 1024, 5.25 * 1024 * 1024].map(sizeText)).toEqual(['0 KB', '1 KB', '2 KB', '320 KB', '5.3 MB'])
  expect(['a.pdf', 'archive.tar.gz', 'README', 'x.somethinglong', '.env'].map(typeOf)).toEqual(['PDF', 'GZ', 'FILE', 'FILE', 'FILE'])
})
