import { Fragment, type ReactNode } from 'react'
import { numbersOf } from '../../editor/numbers'
import type { Part, WrittenLine } from '../../editor/written'

type ProseProps = {
  lines: readonly WrittenLine[]
  /** My membership, to mark where I am mentioned. */
  me: string
  /** The name of somebody now. The one in the text can be old. */
  nameOf: (id: string) => string | undefined
}

/** Written text, only to read. Never as HTML from outside: every element is made here. */
export function Prose({ lines, me, nameOf }: ProseProps) {
  const numbers = numbersOf([...lines])
  const blocks: ReactNode[] = []
  let list: { tag: 'ul' | 'ol'; items: ReactNode[] } | null = null
  lines.forEach((line, i) => {
    const { kind, indent, checked, parts } = line
    const attrs = { 'data-kind': kind, 'data-indent': indent }
    const text = parts.map((part, n) => <Inline key={n} part={part} me={me} nameOf={nameOf} />)
    if (kind !== 'bullet' && kind !== 'number' && kind !== 'check') {
      list = null
      blocks.push(
        <div key={i} {...attrs}>
          {kind === 'heading' ? <h4>{text}</h4> : <p>{text}</p>}
        </div>,
      )
      return
    }
    const tag = kind === 'number' ? 'ol' : 'ul'
    if (list?.tag !== tag) {
      const items: ReactNode[] = []
      const Tag = tag
      list = { tag, items }
      blocks.push(<Tag key={i}>{items}</Tag>)
    }
    list.items.push(
      <li key={i} {...attrs} data-number={numbers[i] ?? undefined} data-checked={kind === 'check' ? checked : undefined}>
        {kind === 'check' && <input type="checkbox" checked={checked} disabled readOnly aria-label="Done" />}
        <p>{text}</p>
      </li>,
    )
  })
  return <div className="prose">{blocks}</div>
}

function Inline({ part, me, nameOf }: { part: Part } & Omit<ProseProps, 'lines'>) {
  const gone = (what: ReactNode) => (part.gone ? <del>{what}</del> : what)
  if ('mention' in part) {
    return gone(
      <span data-type="mention" data-me={part.mention === me ? '' : undefined}>
        @{nameOf(part.mention) ?? part.name}
      </span>,
    )
  }
  let text: ReactNode = part.text
  if (part.code) text = <code>{text}</code>
  if (part.italic) text = <em>{text}</em>
  if (part.bold) text = <strong>{text}</strong>
  if (part.href) {
    text = (
      <a href={part.href} target="_blank" rel="noopener noreferrer">
        {text}
      </a>
    )
  }
  return gone(<Fragment>{text}</Fragment>)
}
