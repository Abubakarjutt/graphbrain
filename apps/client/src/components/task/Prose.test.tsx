// @vitest-environment jsdom
import { LINE } from '@graphbrain/description'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { flatten } from '../../editor/paste'
import { fromText } from '../../editor/written'
import { linesAsHtml } from './copyText'
import { Prose } from './Prose'

afterEach(cleanup)
const people = [
  { id: 'ann', name: 'Ann Lee' },
  { id: 'bob', name: 'Bob Ray' },
]
const TEXT = '# Plan\nSee **this** [shop](https://a.example)\n- one\n1. first\n2. second\n- [x] done\nHi @Ann Lee and @Bob Ray <b>'
const show = (text: string) =>
  render(<Prose lines={fromText(text, people)} me="ann" nameOf={(id) => (id === 'bob' ? 'Robert Ray' : undefined)} />)

it('draws lists, marks and links as what they are, and HTML as text', () => {
  const { container } = show(TEXT)
  expect(screen.getByRole('heading').textContent).toBe('Plan')
  expect(screen.getAllByRole('list')).toHaveLength(3)
  expect([...container.querySelectorAll('[data-number]')].map((el) => el.getAttribute('data-number'))).toEqual(['1', '2'])
  expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true)
  const link = screen.getByRole('link', { name: 'shop' })
  expect([link.getAttribute('href'), link.getAttribute('rel')]).toEqual(['https://a.example', 'noopener noreferrer'])
  expect(container.querySelector('b')).toBeNull()
})

it('shows people with the name they have now, and marks me', () => {
  const { container } = show('@Ann Lee and @Bob Ray')
  expect([...container.querySelectorAll('[data-type=mention]')].map((el) => [el.textContent, el.hasAttribute('data-me')])).toEqual([
    ['@Ann Lee', true],
    ['@Robert Ray', false],
  ])
})

it('marks what is gone', () => {
  const { container } = render(
    <Prose lines={[{ ...LINE, parts: [{ text: 'a ' }, { text: 'b', gone: true }] }]} me="" nameOf={() => undefined} />,
  )
  expect(container.querySelector('del')!.textContent).toBe('b')
})

it('is copied so that the editor reads the same lines back', () => {
  const page = new DOMParser().parseFromString(flatten(linesAsHtml(fromText(TEXT, people)), people), 'text/html')
  expect([...page.querySelectorAll('p')].map((p) => `${p.dataset.kind} ${p.dataset.checked} ${p.innerHTML}`)).toEqual([
    'heading false Plan',
    'text false See <strong>this</strong> <a href="https://a.example">shop</a>',
    'bullet false one',
    'number false first',
    'number false second',
    'check true done',
    expect.stringMatching(/^text false Hi <span .*data-id="ann".*@Ann Lee<\/span> and .*@Bob Ray<\/span> &lt;b&gt;$/),
  ])
})
