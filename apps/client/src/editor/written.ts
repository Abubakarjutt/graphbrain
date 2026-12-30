import {
  isLineEnd,
  isMention,
  keepFormatting,
  kindsOf,
  LINE,
  lineAttributes,
  MAX_INDENT,
  mentionText,
  textOf,
  type LineAttributes,
} from '@graphbrain/description'
import * as Y from 'yjs'
import { linkTarget } from './links'
import type { Person } from './mentions'
import { numbersOf } from './numbers'

// The text of an editor as plain data: to draw it without an editor, and to keep a comment as text. Comments
// are stored in a small part of Markdown, which people can also read as it is in an e-mail. A mention is
// "@Name" there, and who that is stands beside it in `comments.mentions`.

type Marks = { bold?: boolean; italic?: boolean; code?: boolean; href?: string }
export type Part = (({ text: string } & Marks) | { mention: string; name: string }) & {
  /** It is no longer in the text of today. See markGone. */
  gone?: boolean
}
export type WrittenLine = LineAttributes & { parts: Part[] }

export const partText = (part: Part) => ('text' in part ? part.text : `@${part.name}`)
export const lineText = ({ parts }: WrittenLine) => parts.map(partText).join('')

const sameMarks = (a: Marks, b: Marks) =>
  a.bold === b.bold && a.italic === b.italic && a.code === b.code && a.href === b.href

/** Adds a part, to the one before if that looks the same. */
function push(parts: Part[], part: Part) {
  const last = parts.at(-1)
  if ('text' in part && !part.text) return
  if (last && 'text' in last && 'text' in part && last.gone === part.gone && sameMarks(last, part)) {
    parts[parts.length - 1] = { ...last, text: last.text + part.text }
  } else parts.push(part)
}

// To and from a document ------------------------------------------------------------

export function linesOf(doc: Y.Doc): WrittenLine[] {
  const kinds = kindsOf(doc)
  const lines: WrittenLine[] = []
  let parts: Part[] = []
  for (const { insert, attributes } of textOf(doc).toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    if (isLineEnd(insert)) {
      lines.push({ ...lineAttributes(kinds, insert.l), parts })
      parts = []
    } else if (isMention(insert)) parts.push({ mention: insert.m, name: mentionText(insert).slice(1) })
    else {
      const { bold, italic, code, link } = attributes ?? {}
      const href = linkTarget(String((link as { href?: unknown } | undefined)?.href ?? ''))
      push(parts, {
        text: typeof insert === 'string' ? insert : '[...]',
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {}),
        ...(code ? { code: true } : {}),
        ...(href ? { href } : {}),
      })
    }
  }
  if (parts.length) lines.push({ ...LINE, parts })
  return lines
}

export function docOf(lines: WrittenLine[]): Y.Doc {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  const kinds = kindsOf(doc)
  doc.transact(() => {
    for (const { parts, ...attributes } of lines) {
      for (const part of parts) {
        if ('mention' in part) {
          text.insertEmbed(text.length, { m: part.mention, n: part.name }, {})
          continue
        }
        const { bold, italic, code, href } = part
        text.insert(text.length, part.text, {
          ...(bold ? { bold: {} } : {}),
          ...(italic ? { italic: {} } : {}),
          ...(code ? { code: {} } : {}),
          ...(href ? { link: { href } } : {}),
        })
      }
      const id = crypto.randomUUID()
      text.insertEmbed(text.length, { l: id }, {})
      for (const [key, value] of Object.entries(attributes)) {
        if (value !== LINE[key as keyof LineAttributes]) kinds.set(`${id}:${key}`, value)
      }
    }
  })
  return doc
}

/** Everybody mentioned, each once. */
export const mentionedInLines = (lines: WrittenLine[]): string[] => [
  ...new Set(lines.flatMap(({ parts }) => parts.flatMap((part) => ('mention' in part ? [part.mention] : [])))),
]

// Writing it as text ----------------------------------------------------------------

const BARE_LINK = /^https?:\/\/[^\s\\*`[\]<>]+$/
const LINK_TAIL = /[.,;:!?'")]+$/

/** The longest run of backticks. */
const ticksIn = (text: string) => Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))

/** A star between two spaces needs no escape: it can be neither the start nor the end of something. */
const escaped = (text: string) =>
  text.replace(/[\\`[\]*]/g, (sign, at: number) =>
    sign === '*' && text[at - 1] === ' ' && text[at + 1] === ' ' ? sign : `\\${sign}`,
  )

type Piece = { source: string; bold: boolean; italic: boolean; blank: boolean }

function code(text: string) {
  const fence = '`'.repeat(ticksIn(text) + 1)
  const pad = /^`|`$|^ .* $/.test(text) && text.trim() ? ' ' : ''
  return fence + pad + text + pad + fence
}

/** Parts without links between them. Bold never begins or ends at a space: there its stars would mean nothing. */
function marked(parts: Part[]): string {
  const pieces: Piece[] = parts.flatMap((part): Piece[] => {
    if ('mention' in part) return [{ source: `@${part.name}`, bold: false, italic: false, blank: false }]
    const marks = { bold: !!part.bold, italic: !!part.italic }
    if (part.code) return [{ source: code(part.text), ...marks, blank: false }]
    if (!part.bold && !part.italic) return [{ source: escaped(part.text), ...marks, blank: !part.text.trim() }]
    const [, before, inside, behind] = /^(\s*)(.*?)(\s*)$/su.exec(part.text)!
    return [before!, inside!, behind!].flatMap((text) =>
      text ? [{ source: escaped(text), ...marks, blank: !text.trim() }] : [],
    )
  })
  let out = ''
  let now = { bold: false, italic: false }
  const turn = (to: { bold: boolean; italic: boolean }) => {
    out += (to.bold === now.bold ? '' : '**') + (to.italic === now.italic ? '' : '*')
    now = { bold: to.bold, italic: to.italic }
  }
  pieces.forEach((piece, i) => {
    if (piece.blank) {
      const next = pieces.slice(i + 1).find(({ blank }) => !blank)
      turn({ bold: now.bold && !!next?.bold, italic: now.italic && !!next?.italic })
    } else turn(piece)
    out += piece.source
  })
  turn({ bold: false, italic: false })
  return out
}

function inline(parts: Part[]): string {
  const groups: { href?: string; parts: Part[] }[] = []
  // Two pieces of code side by side would share their backticks.
  const joined: Part[] = []
  for (const part of parts) push(joined, part)
  for (const part of joined) {
    const href = 'text' in part ? part.href : undefined
    const last = groups.at(-1)
    if (last && last.href === href) last.parts.push(part)
    else groups.push({ href, parts: [part] })
  }
  let out = ''
  groups.forEach(({ href, parts: some }, i) => {
    if (!href) return void (out += marked(some))
    const text = some.map(partText).join('')
    const plain = some.length === 1 && 'text' in some[0]! && !some[0].bold && !some[0].italic && !some[0].code
    const next = groups[i + 1]?.parts[0]
    const alone = (!out || /\s$/.test(out)) && (!next || /^\s/.test(partText(next)))
    if (plain && alone && text === href && BARE_LINK.test(text) && !LINK_TAIL.test(text)) out += text
    else out += `[${marked(some)}](${href.replace(/[\\()]/g, '\\$&')})`
  })
  return out
}

/** What a line of plain text must not begin with. */
const STARTS = /^(?: |[#-](?: |$)|`{3,}$)/
const NUMBER = /^(\d+)\.(?= |$)/

export function toText(lines: WrittenLine[]): string {
  const numbers = numbersOf(lines)
  const out: string[] = []
  let fence = ''
  lines.forEach((line, i) => {
    const text = lineText(line).replace(/\n/g, ' ')
    if (line.kind === 'code') {
      if (!fence) {
        let end = i
        let ticks = 2
        for (; lines[end]?.kind === 'code'; end += 1) ticks = Math.max(ticks, ticksIn(lineText(lines[end]!)))
        fence = '`'.repeat(ticks + 1)
        out.push(fence)
      }
      out.push(text)
      if (lines[i + 1]?.kind !== 'code') {
        out.push(fence)
        fence = ''
      }
      return
    }
    const written = inline(line.parts).replace(/\n/g, ' ')
    const start = {
      text: '',
      heading: '# ',
      bullet: '- ',
      number: `${numbers[i]}. `,
      check: line.checked ? '- [x] ' : '- [ ] ',
    }[line.kind]
    const safe =
      line.kind !== 'text' ? written : STARTS.test(written) ? `\\${written}` : written.replace(NUMBER, '$1\\.')
    out.push('  '.repeat(line.indent) + start + safe)
  })
  return out.join('\n')
}

// Reading it ------------------------------------------------------------------------

const ESCAPE = /^\\[!-/:-@[-`{-~ ]/

/** Where the text in brackets that opens at `from` ends, if an address follows. */
function endOfLabel(source: string, from: number): number {
  for (let i = from + 1; i < source.length; i += 1) {
    if (ESCAPE.test(source.slice(i, i + 2))) i += 1
    else if (source[i] === '`') {
      const [ticks] = /^`+/.exec(source.slice(i))!
      const end = closing(source, i + ticks.length, ticks.length)
      i = end < 0 ? i + ticks.length - 1 : end + ticks.length - 1
    } else if (source[i] === ']') return source[i + 1] === '(' ? i : -1
  }
  return -1
}
/** The start of the next run of exactly `count` backticks. */
function closing(source: string, from: number, count: number): number {
  const runs = /`+/g
  runs.lastIndex = from
  for (let run = runs.exec(source); run; run = runs.exec(source)) if (run[0].length === count) return run.index
  return -1
}

function read(source: string, people: Person[], outer: Marks): Part[] {
  const parts: Part[] = []
  let marks: Marks = outer
  const toggle = (name: 'bold' | 'italic') => {
    const { [name]: on, ...others } = marks
    marks = on ? others : { ...others, [name]: true }
  }
  const text = (more: string) => push(parts, { text: more, ...marks })
  for (let i = 0; i < source.length; ) {
    const char = source[i]!
    const rest = () => source.slice(i)
    if (char === '\\' && ESCAPE.test(source.slice(i, i + 2))) {
      text(source[i + 1]!)
      i += 2
    } else if (char === '*') {
      if (source[i + 1] !== '*' && source[i - 1] === ' ' && source[i + 1] === ' ') text('*')
      else toggle(source[i + 1] === '*' ? 'bold' : 'italic')
      i += source[i + 1] === '*' ? 2 : 1
    } else if (char === '`') {
      const count = /^`+/.exec(rest())![0].length
      const end = closing(source, i + count, count)
      if (end < 0) text('`'.repeat(count))
      else {
        const inside = source.slice(i + count, end)
        push(parts, { text: /^ .*\S.* $/s.test(inside) ? inside.slice(1, -1) : inside, ...marks, code: true })
      }
      i = end < 0 ? i + count : end + count
    } else if (char === '[' && !outer.href) {
      const end = endOfLabel(source, i)
      const address = end < 0 ? null : /^\(((?:\\.|[^\\()])*)\)/.exec(source.slice(end + 1))
      const href = address && linkTarget(address[1]!.replace(/\\(.)/g, '$1'))
      if (href) {
        for (const part of read(source.slice(i + 1, end), people, { ...marks, href })) push(parts, part)
        i = end + 1 + address[0].length
      } else {
        text('[')
        i += 1
      }
    } else if (char === '@') {
      const person = people.find(
        ({ name }) => source.startsWith(name, i + 1) && !/^[\p{L}\p{N}]/u.test(source.slice(i + 1 + name.length)),
      )
      if (person) parts.push({ mention: person.id, name: person.name })
      else text('@')
      i += 1 + (person?.name.length ?? 0)
    } else {
      const link =
        (char === 'h' || char === 'm') && !outer.href && !/[\p{L}\p{N}]$/u.test(source.slice(0, i)) ? bareLink(rest()) : ''
      if (link) push(parts, { text: link, ...marks, href: link })
      else text(char)
      i += link.length || 1
    }
  }
  return parts
}
const bareLink = (source: string) => {
  // A bare link stands on its own: an address either begins with a scheme or it does not. The two schemes
  // cannot both match the same text, so the first that does is the link.
  const found =
    (/^https?:\/\/[^\s\\*`[\]<>]+/.exec(source)?.[0] ?? '') || (/^mailto:[^\s\\*`[\]<>]+/.exec(source)?.[0] ?? '')
  return found.replace(LINK_TAIL, '').replace(/^https?:?\/*$/, '')
}

/**
 * What a comment says. `mentioned` are the people its `mentions` name: only for them is "@Name" a mention.
 */
export function fromText(body: string, mentioned: Person[]): WrittenLine[] {
  // The longest first: "@Ann Lee" is not Ann.
  const people = mentioned.filter(({ name }) => name).sort((a, b) => b.name.length - a.name.length)
  const lines: WrittenLine[] = []
  let fence: string | null = null
  for (const source of body.split(/\r?\n/)) {
    if (fence !== null) {
      if (source === fence) fence = null
      else lines.push({ ...LINE, kind: 'code', parts: source ? [{ text: source }] : [] })
      continue
    }
    if (/^`{3,}$/.test(source)) {
      fence = source
      continue
    }
    const spaces = /^ */.exec(source)![0].length
    const start = source.slice(spaces)
    const [marker, attributes]: [string, Partial<LineAttributes>] =
      ([
        [/^- \[ \](?: |$)/, { kind: 'check' }],
        [/^- \[x\](?: |$)/i, { kind: 'check', checked: true }],
        [/^-(?: |$)/, { kind: 'bullet' }],
        [/^#(?: |$)/, { kind: 'heading' }],
        [/^\d+\.(?: |$)/, { kind: 'number' }],
      ] as const).flatMap(([pattern, found]) => {
        const match = pattern.exec(start)
        return match ? [[match[0], found] as [string, Partial<LineAttributes>]] : []
      })[0] ?? ['', {}]
    lines.push({
      ...LINE,
      ...attributes,
      indent: Math.min(spaces >> 1, MAX_INDENT),
      parts: read(start.slice(marker.length), people, {}),
    })
  }
  return lines.length ? lines : [{ ...LINE, parts: [] }]
}

// What is no longer there -----------------------------------------------------------

/** Lines of today to compare one with, and words times words in all. Beyond it a line is shown as gone whole. */
const NEAR = 40
const MOST_WORK = 5_000_000

const wordsIn = (line: string) => [...line.matchAll(/\S+/g)].map(({ 0: word, index }) => ({ word, at: index }))

/** Which of `old` are also in `now`, in the same order. */
function kept(old: string[], now: string[]): boolean[] {
  const width = now.length + 1
  const best = new Uint32Array((old.length + 1) * width)
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) {
      best[i * width + j] =
        old[i] === now[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!)
    }
  }
  const out = old.map(() => false)
  for (let i = 0, j = 0; i < old.length && j < now.length; ) {
    if (old[i] === now[j]) {
      out[i] = true
      i += 1
      j += 1
    } else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i += 1
    else j += 1
  }
  return out
}

/** `old` with `gone` on what `now` does not have any more. A line that only moved is still there. */
export function markGone(old: WrittenLine[], now: WrittenLine[]): WrittenLine[] {
  const left = new Map<string, number>()
  for (const line of now) left.set(lineText(line), (left.get(lineText(line)) ?? 0) + 1)
  const take = (text: string) => {
    const count = left.get(text) ?? 0
    if (count) left.set(text, count - 1)
    return count > 0
  }
  const there = old.map((line) => !lineText(line).trim() || take(lineText(line)))
  const others = now
    .map(lineText)
    .filter((text) => text.trim() && take(text))
    .map((text) => wordsIn(text).map(({ word }) => word))
  const sets = others.map((words) => new Set(words))
  let work = 0
  let nth = 0
  const changed = there.filter((is) => !is).length
  return old.map((line, i) => {
    if (there[i]) return line
    const words = wordsIn(lineText(line))
    const middle = Math.round((nth / changed) * others.length)
    nth += 1
    let closest = -1
    let most = 0
    for (let at = Math.max(0, middle - NEAR / 2); at < Math.min(others.length, middle + NEAR / 2); at += 1) {
      const common = words.filter(({ word }) => sets[at]!.has(word)).length
      if (common > most) [closest, most] = [at, common]
    }
    work += closest < 0 ? 0 : words.length * others[closest]!.length
    const stays =
      closest < 0 || work > MOST_WORK
        ? []
        : kept(
            words.map(({ word }) => word),
            others[closest]!,
          )
    if (stays.filter(Boolean).length * 2 < words.length) return cut(line, [[0, Infinity]])
    // A space is gone if the words on both its sides are.
    const ranges: [from: number, to: number][] = []
    words.forEach(({ word, at }, w) => {
      if (stays[w]) return
      if (w > 0 && !stays[w - 1]) ranges.at(-1)![1] = at + word.length
      else ranges.push([at, at + word.length])
    })
    return cut(line, ranges)
  })
}

/** The line with `gone` on these characters. A mention goes whole. */
function cut(line: WrittenLine, ranges: [from: number, to: number][]): WrittenLine {
  const parts: Part[] = []
  let start = 0
  for (const part of line.parts) {
    const text = partText(part)
    const end = start + text.length
    const inside = ranges.filter(([from, to]) => from < end && to > start)
    if ('mention' in part) parts.push(inside.length ? { ...part, gone: true } : part)
    else {
      let at = start
      for (const [from, to] of inside) {
        push(parts, { ...part, text: part.text.slice(at - start, Math.max(from, start) - start) })
        push(parts, { ...part, text: part.text.slice(Math.max(from, start) - start, Math.min(to, end) - start), gone: true })
        at = Math.min(to, end)
      }
      push(parts, { ...part, text: part.text.slice(at - start) })
    }
    start = end
  }
  return { ...line, parts }
}
