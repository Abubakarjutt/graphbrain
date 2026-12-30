// @vitest-environment jsdom
import { DOMSerializer } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import { Person, type SeedLine } from '../../test/editor/person'
import { copiedText, Copier } from './copy'
import { linkTarget } from './links'
import { matching } from './mentions'
import { flatten } from './paste'

/** What other apps get, without the notes to this editor. */
async function copy(...lines: SeedLine[]) {
  const person = await Person.open('A')
  person.seed(lines)
  const { doc, schema } = person.editor.state
  const div = document.createElement('div')
  div.append(new Copier(schema).serializeFragment(doc.content))
  const html = div.innerHTML
  for (const el of div.querySelectorAll('*'))
    for (const name of ['data-line', 'data-kind', 'data-indent', 'data-checked', 'data-type']) el.removeAttribute(name)
  const text = copiedText(doc.slice(0, doc.content.size))
  person.close()
  return { html, plain: div.innerHTML, text }
}
/** Pasted lines, short: kind, indent, tick, then what is in it. */
const lines = (html: string) => {
  const div = document.createElement('div')
  div.innerHTML = flatten(html)
  return [...div.children].map((el) => {
    const { kind, indent, checked } = (el as HTMLElement).dataset
    return `${kind}${indent === '0' ? '' : indent}${checked === 'true' ? '!' : ''}|${el.innerHTML}`
  })
}
const mixed: SeedLine[] = [
  { kind: 'heading', text: 'title' },
  { kind: 'bullet', text: 'a' },
  { kind: 'bullet', indent: 1, text: 'a1' },
  { kind: 'bullet', text: 'b' },
  { kind: 'number', text: 'one' },
  { kind: 'number', indent: 2, text: 'far in' },
  { kind: 'number', text: 'two' },
  { kind: 'check', checked: true, text: 'done' },
  { kind: 'check', text: 'open' },
  { kind: 'code', text: 'if (x) {' },
  { kind: 'code', text: '  y()' },
  { text: 'end' },
]

describe('copying out', () => {
  it('gives other apps real lists, headings and code', async () => {
    const { plain } = await copy(...mixed)
    expect(plain).toBe(
      [
        '<h2>title</h2>',
        '<ul><li><p>a</p><ul><li><p>a1</p></li></ul></li><li><p>b</p></li></ul>',
        '<ol><li><p>one</p><ol><li><p>far in</p></li></ol></li><li><p>two</p></li></ol>',
        '<ul><li><input type="checkbox" checked=""><p>done</p></li><li><input type="checkbox"><p>open</p></li></ul>',
        '<pre><code><span>if (x) {</span>\n<span>  y()</span></code></pre>',
        '<p>end</p>',
      ].join(''),
    )
  })
  it('gives one line, or part of one, as words', async () => {
    expect((await copy({ kind: 'bullet', text: 'milk' })).plain).toBe('<p>milk</p>')
  })
  it('goes on counting where a list was interrupted by one that is indented further', async () => {
    const { plain } = await copy(
      { kind: 'number', text: 'one' },
      { indent: 1, text: 'more' },
      { kind: 'number', text: 'two' },
    )
    expect(plain).toBe('<ol><li><p>one</p></li></ol><p>more</p><ol start="2"><li><p>two</p></li></ol>')
  })
  it('gives plain text a line for each line, with names', async () => {
    expect((await copy({ kind: 'bullet', text: 'hi @Ann' }, { text: '' }, { text: 'end' })).text).toBe('hi @Ann\n\nend')
  })
  it('is read back here as it was', async () => {
    const { html } = await copy(...mixed)
    const marked = html.replace('<h2', '<h2 data-pm-slice="1 1 []"')
    expect(flatten(marked)).toContain('data-pm-slice="1 1 []"')
    expect(lines(marked)).toEqual([
      ...['heading|title', 'bullet|a', 'bullet1|a1', 'bullet|b', 'number|one', 'number2|far in', 'number|two'],
      ...['check!|done', 'check|open', 'code|if (x) {', 'code|  y()', 'text|end'],
    ])
  })
  it('is read as any page when it went through another app', async () => {
    const { plain } = await copy(...mixed)
    expect(lines(plain)).toEqual([
      ...['heading|title', 'bullet|a', 'bullet1|a1', 'bullet|b', 'number|one', 'number1|far in', 'number|two'],
      ...['check!|done', 'check|open', 'code|if (x) {', 'code|  y()', 'text|end'],
    ])
  })
  it('leaves the way a page is read back by the editor alone', async () => {
    const person = await Person.open('A')
    person.seed([{ kind: 'check', checked: true, text: 'a' }])
    const div = document.createElement('div')
    div.append(DOMSerializer.fromSchema(person.editor.schema).serializeFragment(person.editor.state.doc.content))
    expect(div.innerHTML).toBe('<p data-kind="check" data-indent="0" data-checked="true">a</p>')
    person.close()
  })
})

describe('what a page may bring', () => {
  const marked = (inner: string) => `<p data-line data-kind="text" data-pm-slice="1 1 []">${inner}</p>`
  const hostile =
    '<img src=x onerror=a()>a<video src=x onerror=a()>b<source onerror=a()></video><b onclick=a() class=c id=d>c</b>' +
    '<iframe src=x>d</iframe><span style="font-weight:700;background:url(x)" onmouseover=a()>e</span><svg onload=a()></svg>'
  it.each([
    ['any page', `<p>${hostile}</p>`],
    ['one that says it was copied here', marked(hostile)],
  ])('is formatting only: %s', (_, html) => {
    expect(lines(html)).toEqual(['text|a<strong>c</strong><strong>e</strong>'])
  })
  it('turns bold and italic that other elements have as a style into the tags it parses', () => {
    const styled =
      '<font style="font-weight:bold;color:red" color=red>a</font><u style="font-style:italic">b</u><kbd>c</kbd>' +
      '<a href="javascript:x" style="font-weight:700">d</a>'
    const want = '<strong>a</strong><em>b</em>c<strong>d</strong>'
    for (const html of [`<p>${styled}</p>`, marked(styled)]) expect(lines(html)).toEqual([`text|${want}`])
  })
  it('handles spans with inline styles', () => {
    const html = '<p><span style="font-weight:700">fat</span> <span style="font-style:italic">slanted</span></p>'
    expect(lines(html)).toEqual(['text|<strong>fat</strong> <em>slanted</em>'])
  })
  it('is no structure of its own', () => {
    const slice = (value: string) => flatten(marked('x').replace('1 1 []', value)).match(/data-pm-slice="(.*?)"/)?.[1]
    expect(slice('1 0 [&quot;line&quot;,{&quot;kind&quot;:&quot;evil&quot;}]')).toBe('1 0 []')
    expect(slice('9 9 -7 []')).toBe('1 1 []')
    expect(slice('x')).toBe('1 1 []')
  })
  it('is a link only to an address that is allowed, and stored whole', () => {
    const links = '<a href="example.com/a" target=x>a</a><a href="javascript:a()">b</a><a href="/tasks">c</a>'
    for (const html of [`<p>${links}</p>`, marked(links)]) {
      expect(lines(html)).toEqual(['text|<a href="https://example.com/a">a</a>bc'])
    }
  })
})

it('has no formatting without a button', async () => {
  const person = await Person.open('A')
  expect(Object.keys(person.editor.schema.marks).sort()).toEqual(['bold', 'code', 'italic', 'link'])
  // From a changed app: shown without it.
  person.seed([{ text: 'alpha' }])
  person.binding.text.format(0, 5, { underline: {}, strike: {} })
  person.binding.redraw()
  expect(person.shape()).toBe('p(alpha)')
  person.close()
})

describe('links', () => {
  it.each([
    ['https://example.com/a?b#c', 'https://example.com/a?b#c'],
    ['HTTP://example.com', 'HTTP://example.com'],
    ['mailto:ann@example.com', 'mailto:ann@example.com'],
    [' example.com/a ', 'https://example.com/a'],
    ['example.com:8080', 'https://example.com:8080'],
    ['ann@example.com', 'mailto:ann@example.com'],
  ])('%s is allowed', (typed, target) => expect(linkTarget(typed)).toBe(target))
  it.each([
    '',
    'word',
    'javascript:alert(1)',
    'java\nscript:alert(1)',
    '\u0001javascript:a.b',
    'data:text/html,x',
    'file:///etc',
    'tel:1',
    '//evil.com',
    '/tasks',
    'https://',
    'javascript:x@y.z',
  ])('%j is not', (typed) => expect(linkTarget(typed)).toBeNull())
  it('one from a changed app cannot be clicked', async () => {
    const person = await Person.open('A')
    person.seed([{ text: 'bad' }])
    person.binding.text.format(0, 3, { link: { href: 'javascript:alert(1)' } })
    person.binding.redraw()
    expect(person.editor.view.dom.querySelector('a')!.getAttribute('href')).toBe('')
    person.close()
  })
})

describe('mentions', () => {
  const people = [
    { id: '1', name: 'Änne Öst' },
    { id: '2', name: 'Bob Baker' },
    { id: '3', name: 'Mary Ann van Dam' },
  ]
  const found = (query: string) => matching(people, query).map(({ id }) => id)
  it('finds people by any part of their name, without accents or case', () => {
    expect(found('an')).toEqual(['1', '3'])
    expect(found('BA')).toEqual(['2'])
    expect(found('mary a')).toEqual(['3'])
    expect(found('ob')).toEqual([])
    expect(
      matching(
        Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: 'Ann' })),
        '',
      ),
    ).toHaveLength(8)
  })
  it('keeps a pasted one only for somebody who may be mentioned, with their own name', () => {
    const mention = (id: string) => `<span data-type="mention" data-id="${id}" data-label="The Boss">@The Boss</span>`
    const div = document.createElement('div')
    div.innerHTML = flatten(`<p>${mention('2')} ${mention('9')}</p>`, people)
    const [known] = div.querySelectorAll('span')
    expect([known!.dataset.type, known!.dataset.label, known!.textContent]).toEqual([
      'mention',
      'Bob Baker',
      '@Bob Baker',
    ])
    // The other one is only the text it showed.
    expect(div.querySelectorAll('span')).toHaveLength(1)
    expect(div.textContent).toBe('@Bob Baker @The Boss')
  })
  it('also where the HTML would mean something else if it were read a second time', () => {
    // Read once, the mention is text in a <style>. Written out and read again, it is an element.
    const hidden = '<span data-type="mention" data-id="9" data-label="Eve">@Eve</span>'
    const html = `<i data-unknown></i><form><math><mtext></form><form><mglyph><style></math>${hidden}</style></mglyph></form></mtext></math>x`
    expect(flatten(html, people)).not.toContain('mention')
  })
})
