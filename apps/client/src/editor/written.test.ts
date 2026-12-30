import { keepFormatting, LINE, textOf, type LineKind } from '@graphbrain/description'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { docOf, fromText, linesOf, markGone, toText, type Part, type WrittenLine } from './written'

const line = (parts: (string | Part)[], more: Partial<WrittenLine> = {}): WrittenLine => ({
  ...LINE,
  ...more,
  parts: parts.map((part) => (typeof part === 'string' ? { text: part } : part)),
})
const of = (kind: LineKind, text: string, more: Partial<WrittenLine> = {}) => line(text ? [text] : [], { kind, ...more })
const ANN = { id: 'm-ann', name: 'Ann Lee' }
const people = [ANN, { id: 'm-an', name: 'Ann' }, { id: 'm-star', name: 'Bo *star* Ray' }]
const at = ({ id, name }: { id: string; name: string }): Part => ({ mention: id, name })

/** What there is to write, by what it is called. */
const CASES: Record<string, [lines: WrittenLine[], text?: string]> = {
  'plain lines': [[line(['One']), line([]), line(['Three'])], 'One\n\nThree'],
  marks: [
    [line(['a ', { text: 'bold', bold: true }, ' ', { text: 'slanted', italic: true }, ' ', { text: 'x = 1', code: true }])],
    'a **bold** *slanted* `x = 1`',
  ],
  'marks that touch': [
    [line([{ text: 'a', bold: true }, { text: 'b', italic: true }, { text: 'c', bold: true, italic: true }, 'd'])],
  ],
  'bold code': [[line([{ text: 'a`b', code: true, bold: true }])]],
  'signs that are only signs': [[line(['2 * 3 * 4, a*b*c, `x`, [y](z), \\ and \\* **no**'])]],
  'a sum': [[line(['2 * 3 * 4 = 24'])], '2 * 3 * 4 = 24'],
  'a link': [[line(['See ', { text: 'the shop (new)', href: 'https://a.example/b(c)' }, '.'])]],
  'a link that is its own text': [[line(['See ', { text: 'https://a.example/b', href: 'https://a.example/b' }, ' now'])], 'See https://a.example/b now'],
  'a link with bold in it': [[line([{ text: 'a ', href: 'mailto:a@b.co' }, { text: 'b', bold: true, href: 'mailto:a@b.co' }])]],
  mentions: [[line([at(ANN), ' and ', at(people[1]!), ', see ', at(people[2]!)])]],
  lists: [
    [of('bullet', 'a'), of('bullet', 'b', { indent: 1 }), of('number', 'c'), of('number', 'd'), of('check', 'e', { checked: true }), of('check', 'f')],
    '- a\n  - b\n1. c\n2. d\n- [x] e\n- [ ] f',
  ],
  heading: [[of('heading', 'Title'), of('text', 'in', { indent: 2 })], '# Title\n    in'],
  code: [[of('code', 'if (a) {'), of('code', '  b("**")'), of('code', '```'), of('code', '\\```'), of('code', '}'), line(['after'])]],
  'text that looks like a list': [[line(['- a']), line(['1. b']), line(['# c']), line(['- [ ] d']), line(['```']), line(['  e'])]],
  'empty items': [[of('bullet', ''), of('number', ''), of('check', ''), of('heading', '')]],
}
describe('text of a comment', () => {
  for (const [name, [lines, text]] of Object.entries(CASES)) {
    it(`keeps ${name}`, () => {
      const written = toText(lines)
      if (text !== undefined) expect(written).toBe(text)
      expect(fromText(written, people)).toEqual(lines)
      expect(linesOf(docOf(lines))).toEqual(lines)
    })
  }

  it('keeps any mixture of signs', () => {
    const signs = ['*', '**', '`', '\\', '[', ']', '(', ')', ' ', 'a', 'https://a.b/', '# ', '- ', '1. ', '```', '@Ann', '@']
    let seed = 7
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let run = 0; run < 3000; run += 1) {
      const parts: Part[] = []
      for (let i = 0; i < 1 + pick(4); i += 1) {
        const text = Array.from({ length: 1 + pick(5) }, () => signs[pick(signs.length)]).join('')
        parts.push({ text, ...(pick(3) ? {} : { bold: true }), ...(pick(3) ? {} : { italic: true }), ...(pick(4) ? {} : { code: true }) })
      }
      const plain = (lines: WrittenLine[]) => lines.map((one) => one.parts.map((part) => ('text' in part ? part.text : part.name)).join(''))
      const lines = [line(parts)]
      expect(plain(fromText(toText(lines), [])), JSON.stringify(parts)).toEqual(plain(lines))
    }
  })

  it('reads what another app wrote without failing, and links only to safe addresses', () => {
    expect(fromText('**never closed', [])).toEqual([line([{ text: 'never closed', bold: true }])])
    expect(fromText('[a](javascript:alert(1))', [])[0]!.parts.some((part) => 'href' in part)).toBe(false)
    expect(fromText('```\nopen', [])).toEqual([of('code', 'open')])
    expect(fromText('', [])).toEqual([line([])])
  })

  it('takes a name for a mention only if that person was mentioned', () => {
    expect(fromText('@Ann Lee, @Ann', [ANN])).toEqual([line([at(ANN), ', @Ann'])])
  })

  it('links a bare mailto address, but not one stuck to a word', () => {
    expect(fromText('mailto:someone@example.com', [])).toEqual([
      line([{ text: 'mailto:someone@example.com', href: 'mailto:someone@example.com' }]),
    ])
    // As with a bare https link, the address must stand on its own: a letter or number before it makes it
    // part of a word, not a link.
    expect(fromText('aimailto:someone@example.com', [])).toEqual([line(['aimailto:someone@example.com'])])
  })
})

it('reads a line behind the last end, and objects of newer apps', () => {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  text.insert(0, 'open')
  text.insertEmbed(4, { q: 1 })
  expect(linesOf(doc)).toEqual([line(['open[...]'])])
})

describe('what is no longer there', () => {
  const gone = (old: WrittenLine[], now: WrittenLine[]) =>
    markGone(old, now).map(({ parts }) =>
      parts.map((part) => (part.gone ? `<${'text' in part ? part.text : `@${part.name}`}>` : 'text' in part ? part.text : `@${part.name}`)).join(''),
    )
  it('marks lines and words, and not what only moved', () => {
    const old = [line(['Keep this']), line(['Drop this line']), line(['Ask the shop today'])]
    expect(gone(old, [line(['Ask the shop']), line(['Keep this'])])).toEqual(['Keep this', '<Drop this line>', 'Ask the shop <today>'])
  })
  it('marks a whole line when little of it is left', () => {
    expect(gone([line(['The old plan was to clear the field'])], [line(['The new text says something else'])])).toEqual([
      '<The old plan was to clear the field>',
    ])
  })
  it('keeps marks and mentions', () => {
    const old = [line([{ text: 'Both words stay', bold: true }, ' for ', at(ANN)])]
    expect(markGone(old, [line(['Both words stay for'])])).toEqual([
      line([{ text: 'Both words stay', bold: true }, ' for ', { ...at(ANN), gone: true }]),
    ])
  })
  it('stays quick with long texts', () => {
    const long = (word: string) => Array.from({ length: 4000 }, (_, i) => line([`${word} ${i} and some more words`]))
    const start = performance.now()
    markGone(long('old'), long('new'))
    expect(performance.now() - start).toBeLessThan(1500)
  })
})
