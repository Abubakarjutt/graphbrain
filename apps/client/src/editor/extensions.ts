import { Node } from '@tiptap/core'
import Code from '@tiptap/extension-code'
import StarterKit from '@tiptap/starter-kit'
import type { LineBinding } from './binding'
import { CoEditing } from './coEditing'
import { Line } from './line'
import { mentionExtensions, type Person } from './mentions'

/** A web or mail address. One without a scheme, as people type it, becomes https. Null for anything else. */
export function linkTarget(typed: string): string | null {
  // eslint-disable-next-line no-control-regex -- browsers ignore these in "java\nscript:"
  const address = typed.replace(/[\u0000-\u0020]/g, '')
  if (/^(https?:\/\/|mailto:)./i.test(address)) return address
  if (/^[^/:@]+@[^/:@]+\.[^/:@]+$/.test(address)) return `mailto:${address}`
  return /^[^/:@]+\.[^/:@]+(:\d+)?([/?#].*)?$/.test(address) ? `https://${address}` : null
}

const NOT_USED = [
  ...['undoRedo', 'document', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'listKeymap'],
  ...['blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'trailingNode', 'code'],
] as const

/** Everything a description's editor needs. */
export const editorExtensions = (options: { binding: LineBinding; people: () => Person[] }) => [
  StarterKit.configure({
    ...Object.fromEntries(NOT_USED.map((name) => [name, false])),
    link: { openOnClick: false, defaultProtocol: 'https', isAllowedUri: (url) => linkTarget(url) !== null },
  }),
  // Two people can make the same word code and bold, so the two must go together.
  Code.extend({ excludes: '' }),
  Node.create({ name: 'doc', topNode: true, content: 'line+' }),
  Line,
  ...mentionExtensions(options.people),
  CoEditing.configure({ binding: options.binding }),
]
