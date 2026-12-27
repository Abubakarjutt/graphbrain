import { Node } from '@tiptap/core'
import Code from '@tiptap/extension-code'
import StarterKit from '@tiptap/starter-kit'
import type { LineBinding } from './binding'
import { CoEditing } from './coEditing'
import { Line } from './line'
import { LinkClicks, linkTarget } from './links'
import { mentionExtensions, type Person } from './mentions'

const NOT_USED = [
  ...['undoRedo', 'document', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'listKeymap'],
  ...['blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'trailingNode', 'code'],
  // No button for them.
  ...['underline', 'strike'],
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
  Line.configure({ people: options.people }),
  LinkClicks,
  ...mentionExtensions(options.people),
  CoEditing.configure({ binding: options.binding }),
]
